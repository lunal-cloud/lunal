export const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (Number((bytes / 1024).toFixed(1)) < 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}
