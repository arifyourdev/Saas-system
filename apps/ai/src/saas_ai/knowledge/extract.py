"""
Reads the text in a file. Files come from anyone who can upload, and reading formats such as PDF is where parsers fail.
So it happens in a process of its own, which knows no secrets, cannot write or start anything, and is stopped when it
takes too much memory or time.
"""

import asyncio
import csv
import io
import logging
import sys
import zipfile
from pathlib import PurePath
from xml.etree import ElementTree  # nosemgrep: python.lang.security.use-defused-xml.use-defused-xml

from saas_ai.text import clean

MAX_CHARACTERS = 500_000
_MAX_MEMORY = 512 * 1024 * 1024
_CPU_SECONDS = 20
_WALL_SECONDS = 30
_MAX_XML = 50 * 1024 * 1024
_WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

log = logging.getLogger(__name__)
# Each one may take half a gigabyte.
_at_once = asyncio.Semaphore(2)


async def text_of(file_name: str, content: bytes) -> str:
    """Empty if there is nothing to read in it, or if it cannot be read. The file is still found by its name."""
    kind = PurePath(file_name).suffix.lower().removeprefix(".")
    if kind not in READERS:
        return ""
    async with _at_once:
        process = await asyncio.create_subprocess_exec(
            sys.executable,
            *("-I", "-m", __name__, kind),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            env={},
        )
        try:
            async with asyncio.timeout(_WALL_SECONDS):
                output, _ = await process.communicate(content)
        except TimeoutError:
            log.warning("A file took too long to read", extra={"kind": kind})
            return ""
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()
    if process.returncode != 0:
        log.warning("A file could not be read", extra={"kind": kind, "exit": process.returncode})
        return ""
    return output.decode()


def _plain(content: bytes) -> str:
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        return content.decode("utf-16", "replace")
    try:
        return content.decode("utf-8-sig")
    except UnicodeDecodeError:
        return content.decode("cp1252", "replace")


def _table(content: bytes) -> str:
    """Each row with the names of its columns, so that it is still understood when it stands alone."""
    text = _plain(content)
    try:
        dialect: type[csv.Dialect] = csv.Sniffer().sniff(text[:10_000], ",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = csv.reader(io.StringIO(text), dialect)
    header = next(rows, [])
    lines: list[str] = []
    length = 0
    for row in rows:
        pairs = zip(header, row, strict=False)
        line = "; ".join(f"{name}: {value}" for name, value in pairs if value.strip())
        length += len(line)
        lines.append(line)
        if length > MAX_CHARACTERS:
            break
    return "\n".join(lines) or "; ".join(header)


def _pdf(content: bytes) -> str:
    from pypdf import PdfReader  # noqa: PLC0415 - only this process needs it, after its limits are set

    pages: list[str] = []
    for page in PdfReader(io.BytesIO(content)).pages:
        pages.append(page.extract_text())
        if sum(map(len, pages)) > MAX_CHARACTERS:
            break
    return "\n\n".join(pages)


def _document(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as archive, archive.open("word/document.xml") as document:
        xml = document.read(_MAX_XML)
    paragraphs = [
        "".join(_letters(node) for node in paragraph.iter())
        for paragraph in ElementTree.fromstring(xml).iter(f"{_WORD}p")  # noqa: S314 - in a limited process
    ]
    return "\n\n".join(filter(None, paragraphs))


def _letters(node: ElementTree.Element) -> str:
    match node.tag.removeprefix(_WORD):
        case "t":
            return node.text or ""
        case "tab":
            return "\t"
        case "br":
            return "\n"
    return ""


READERS = {"txt": _plain, "md": _plain, "csv": _table, "pdf": _pdf, "docx": _document}


def _limit_this_process() -> None:
    import resource  # noqa: PLC0415 - does not exist on Windows, where only the editor reads this file

    for what, limit in (
        (resource.RLIMIT_AS, _MAX_MEMORY),
        (resource.RLIMIT_CPU, _CPU_SECONDS),
        (resource.RLIMIT_FSIZE, 0),
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_NPROC, 0),
    ):
        resource.setrlimit(what, (limit, limit))


def main() -> None:
    _limit_this_process()
    text = READERS[sys.argv[1]](sys.stdin.buffer.read())[:MAX_CHARACTERS]
    sys.stdout.buffer.write(clean(text).encode())


if __name__ == "__main__":
    main()
