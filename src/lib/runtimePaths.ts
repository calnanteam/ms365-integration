import fs from 'fs'
import path from 'path'

export const IS_VERCEL = process.env.VERCEL === '1'

const LOCAL_DATA_DIR = path.resolve(process.cwd(), 'data')
const VERCEL_DATA_DIR = path.join('/tmp', 'ms365-assistant-data')

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

export function resolveWritableDataFile(filename: string): string {
  const targetDir = IS_VERCEL ? VERCEL_DATA_DIR : LOCAL_DATA_DIR
  const targetPath = path.join(targetDir, filename)

  ensureDir(path.dirname(targetPath))

  if (IS_VERCEL && !fs.existsSync(targetPath)) {
    const seedPath = path.join(LOCAL_DATA_DIR, filename)
    if (fs.existsSync(seedPath)) {
      fs.copyFileSync(seedPath, targetPath)
    }
  }

  return targetPath
}
