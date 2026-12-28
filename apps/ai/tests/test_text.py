"""Reading and cutting text, without a database."""

import io
import zipfile

import pytest

from saas_ai.knowledge.chunking import MAX_LENGTH, MAX_PIECES, pieces_of
from saas_ai.knowledge.extract import MAX_CHARACTERS, text_of


def test_short_text_stays_whole() -> None:
    assert pieces_of("WEB-1 Title", "First.\n\nSecond.") == ["WEB-1 Title\n\nFirst.\n\nSecond."]


def test_a_title_alone_can_be_found() -> None:
    assert pieces_of("WEB-1 Title", "  \n ") == ["WEB-1 Title"]


def test_long_text_is_cut_between_paragraphs() -> None:
    paragraphs = [f"Paragraph {number}. " + "word " * 100 for number in range(10)]
    pieces = pieces_of("T", "\n\n".join(paragraphs))
    assert len(pieces) == 5
    assert all(piece.startswith("T\n\nParagraph") for piece in pieces)
    assert all(paragraph.strip() in "".join(pieces) for paragraph in paragraphs)


@pytest.mark.parametrize("words", ["word " * 2_000, "x" * 10_000, "One sentence. " * 700, "line\n" * 2_000])
def test_nothing_is_lost_or_too_long(words: str) -> None:
    pieces = [piece.removeprefix("T\n\n") for piece in pieces_of("T", words)]
    assert max(map(len, pieces)) <= MAX_LENGTH
    assert "".join("".join(pieces).split()) == "".join(words.split())


def test_a_huge_text_has_an_end() -> None:
    assert len(pieces_of("T", "x" * MAX_LENGTH * 1_000)) == MAX_PIECES


async def test_plain_text_in_any_encoding() -> None:
    assert await text_of("a.txt", "Grüße".encode()) == "Grüße"
    assert await text_of("a.TXT", "Grüße".encode("cp1252")) == "Grüße"
    assert await text_of("a.md", "Grüße".encode("utf-16")) == "Grüße"
    assert await text_of("a.txt", b"a\x00b") == "ab"


async def test_rows_of_a_table_name_their_columns() -> None:
    assert await text_of("a.csv", b"Name;City\nAda;London\nAlan;\n") == "Name: Ada; City: London\nName: Alan"


def document(xml: str) -> bytes:
    file = io.BytesIO()
    with zipfile.ZipFile(file, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", xml)
    return file.getvalue()


WORD = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'


async def test_a_word_document() -> None:
    xml = f"<w:d {WORD}><w:p><w:r><w:t>One </w:t><w:t>two</w:t></w:r></w:p><w:p/><w:p><w:t>Three</w:t></w:p></w:d>"
    assert await text_of("a.docx", document(xml)) == "One two\n\nThree"


def pdf(words: str) -> bytes:
    stream = f"BT /F1 12 Tf 20 100 Td ({words}) Tj ET".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    file = b"%PDF-1.4\n"
    places = []
    for number, content in enumerate(objects, 1):
        places.append(len(file))
        file += b"%d 0 obj\n%s\nendobj\n" % (number, content)
    table = b"".join(b"%010d 00000 n \n" % place for place in places)
    end = len(file)
    return (
        file
        + b"xref\n0 6\n0000000000 65535 f \n%s" % table
        + b"trailer << /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % end
    )


async def test_a_pdf() -> None:
    assert await text_of("a.pdf", pdf("Refunds take five days")) == "Refunds take five days"


@pytest.mark.parametrize("name", ["a.pdf", "a.docx", "a.exe", "noending"])
async def test_what_cannot_be_read_is_empty(name: str) -> None:
    assert await text_of(name, b"\x00\x01 not what it says") == ""


async def test_a_bomb_does_no_harm() -> None:
    """A small file that unpacks to more than is read, and entities that multiply."""
    paragraph = "<w:p><w:t>" + "a" * 1_000 + "</w:t></w:p>"
    huge = document(f"<w:d {WORD}>" + paragraph * 60_000 + "</w:d>")
    assert len(await text_of("a.docx", huge)) <= MAX_CHARACTERS
    entities = '<!ENTITY a "aaaaaaaaaa">' + "".join(
        f'<!ENTITY {new} "{f"&{old};" * 20}">' for old, new in zip("abcdefgh", "bcdefghi", strict=True)
    )
    assert (
        await text_of("a.docx", document(f"<!DOCTYPE x [{entities}]><w:p {WORD}><w:t>&i;</w:t></w:p>")) == ""
    )


async def test_the_reader_knows_no_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    """What reads a file starts with an empty environment, so a hole in a parser finds nothing to take."""
    seen: dict[str, object] = {}

    async def start(*arguments: str, **options: object) -> None:
        seen.update(options, arguments=arguments)
        raise BlockingIOError

    monkeypatch.setattr("asyncio.create_subprocess_exec", start)
    with pytest.raises(BlockingIOError):
        await text_of("a.txt", b"x")
    assert seen["env"] == {}
    assert "-I" in seen["arguments"]  # type: ignore[operator]
