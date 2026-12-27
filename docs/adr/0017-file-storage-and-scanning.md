# ADR 0017: Files go straight to S3, wait in a separate bucket, and are scanned by ClamAV

Status: accepted, 2026-12-27

## 1. Context

Tasks have attachments of up to 100 MB. Anyone with an account can upload, and colleagues download what they find.

## 2. Problem

How do files get in and out without tying up the API, and how do we make sure that nobody can download one that was not checked?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Send files through the API | Simple rules, but a few slow uploads occupy servers that answer everyone else |
| Signed PUT address | Common, but does not limit the size: someone can announce 1 KB and send 5 GB |
| **Signed POST form** | S3 itself enforces the exact size, name and time limit |
| Scan after publishing, block by a flag | A mistake with the flag serves an unchecked file |
| **Two buckets, with only clean files copied to the second** | Downloads are signed for the second bucket only, so an unchecked file has no address |

| Scanner | Assessment |
|---|---|
| **ClamAV, in a container of ours** | Free, same in development and production, files stay with us. Needs about 1 GB of memory |
| Amazon GuardDuty Malware Protection for S3 | Nothing to run, paid for each file and gigabyte. Exists only on AWS, so tests could not use it |
| Commercial scanning APIs | Better detection, but customer files leave our systems |

| Storage for development | Assessment |
|---|---|
| MinIO | The usual choice until its free edition was wound down |
| **SeaweedFS** | Apache licence, about 100 MB of memory. We tested signed forms, conditional copies and CORS against it |
| A real S3 bucket | Exact, but every developer and CI run needs AWS access |

## 4. Selected solution

The API reserves the space, saves a row and signs a form. The browser sends the file to the uploads bucket and calls `complete`. A worker streams the file to ClamAV, and copies it to the files bucket only if the answer is exactly "OK" and the upload has not changed since. Downloads are signed for 5 minutes and always arrive as a download.

## 5. Reasons for selection

Each safeguard is enforced by a system that cannot forget it: size and name by S3, "unchanged" by the copy condition, "scanned" by which bucket a file is in.

## 6. Advantages

- Large files cost the API nothing
- Replacing a file during its scan does not get it published
- A scanner that is down delays files and never lets one through

## 7. Disadvantages

- Three steps for the client instead of one
- A file can be downloaded only some seconds after its upload
- One more container to run and keep up to date

## 8. Scalability implications

Scanning runs in the worker and is limited by the scanner's processor. More scanner containers add capacity. A busy scanner makes files wait and slows nothing else.

## 9. Security implications

Antivirus finds known malware only. It cannot look into encrypted archives, so downloads never open inside the browser, and programs cannot be attached. Files come from the storage's domain, away from our cookies.

## 10. Future migration strategy

`FileStorage` and `MalwareScanner` are the only classes that know these systems. GuardDuty can replace the second one, with its result arriving as an event. Files above 100 MB would need multipart uploads.
