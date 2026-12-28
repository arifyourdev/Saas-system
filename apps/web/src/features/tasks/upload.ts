import type { Upload } from '@saas/contracts';

/** Sends the file straight to the storage, which takes exactly this file and nothing else. */
export function sendFile(
  { url, fields }: Upload['upload'],
  file: File,
  onProgress: (part: number) => void,
): Promise<void> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('file', file);
  // Not fetch, because that cannot say how much was sent.
  const request = new XMLHttpRequest();
  return new Promise((resolve, reject) => {
    request.upload.addEventListener('progress', ({ loaded, total }) => {
      if (total > 0) onProgress(loaded / total);
    });
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new Error(`The storage answered ${request.status}`));
    });
    request.addEventListener('error', () => {
      reject(new Error('The storage did not answer'));
    });
    request.open('POST', url);
    request.send(form);
  });
}
