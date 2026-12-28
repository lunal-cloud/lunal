/** "340 KB", "1.2 MB". */
export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (Math.round(bytes / 1024) < 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
