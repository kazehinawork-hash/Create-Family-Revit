/**
 * One message may carry this many files. Web and server read the same constant so
 * the composer never offers more than the API accepts (and vice versa).
 */
export const MAX_CHAT_ATTACHMENTS = 8;

/** Uploads over this size are rejected before they reach the disk. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
