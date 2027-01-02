/**
 * Whether a command is a server or a watcher: it runs until it's stopped, so
 * it's started again in a new sandbox, and doesn't keep one from pausing.
 */
export const isServerCommand = (command: string) =>
  /\b(dev|serve|server|start|preview|watch)\b|\b(uvicorn|gunicorn|nodemon|hypercorn|jupyter)\b|\bflask run\b|\brails (s|server)\b|http\.server|\bcompose up\b/i.test(
    command,
  )
