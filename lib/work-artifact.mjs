import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export async function readActivityImage(work, task, artifact) {
  const workspace = work.workspaceDir || task.workspaceDir
  if (!workspace || !artifact?.path) return null
  let file
  try {
    const root = await realpath(workspace)
    const path = await realpath(resolve(root, artifact.path))
    const local = relative(root, path)
    if (!local || isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) return null
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const info = await file.stat()
    if (!info.isFile() || info.size > 5 * 1024 * 1024) return null
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== info.size) return null
    const data = bytes.subarray(0, bytesRead)
    const mime = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
      : data[0] === 255 && data[1] === 216 && data[2] === 255 ? 'image/jpeg'
        : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null
    return mime ? { mime, content: data.toString('base64') } : null
  } catch { return null }
  finally { await file?.close() }
}
