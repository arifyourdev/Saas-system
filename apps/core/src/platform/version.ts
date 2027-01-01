/** The commit this was built from. apps/core/Dockerfile writes it into the image. */
export const version = process.env['APP_VERSION'] || 'dev';
