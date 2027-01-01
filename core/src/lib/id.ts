/** A fresh row id, like Prisma's cuid(): a letter, then lowercase letters and digits. For a row whose id is needed before it's there. */
export const newId = () => `c${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
