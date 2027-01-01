import { z } from 'zod'
import { isMediaType, MEDIA_TYPE_MAX } from './media-type.js'

export const MAX_ATTACHMENT_COUNT = 10
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_ATTACHMENTS_BYTES = 10 * 1024 * 1024

const decodedBytes = (base64: string) => Buffer.byteLength(base64, 'base64')

export const taskAttachments = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(255),
      mime: z
        .string()
        .overwrite((mime) => mime.replace(/^[ \t]+|[ \t]+$/g, ''))
        .max(MEDIA_TYPE_MAX)
        .refine((mime) => mime === '' || isMediaType(mime), 'Invalid file type.'),
      base64: z
        .string()
        .max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4, 'Each file can be up to 5 MB.')
        .refine((value) => decodedBytes(value) <= MAX_ATTACHMENT_BYTES, 'Each file can be up to 5 MB.'),
    }),
  )
  .max(MAX_ATTACHMENT_COUNT, 'Up to 10 files at a time.')
  .refine(
    (files) => files.reduce((sum, file) => sum + decodedBytes(file.base64), 0) <= MAX_ATTACHMENTS_BYTES,
    'Files can be up to 10 MB together.',
  )
