// Reproduce visual QA from the actual raster embedded in the project's sample file.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = fileURLToPath(new URL('../', import.meta.url))
process.chdir(root)
const require = createRequire(import.meta.resolve('fabric/node'))
const { createCanvas, loadImage } = require('canvas')
mkdirSync('artifacts', { recursive: true })
const archive = await JSZip.loadAsync(readFileSync('lac-example.lac'))
const name = Object.keys(archive.files).find(name => name.startsWith('2D/Objects/') && name.endsWith('.png'))
const image = await loadImage(await archive.file(name).async('nodebuffer'))
const scale = Math.min(1, Math.sqrt(1_000_000 / (image.width * image.height)))
const w = Math.round(image.width * scale), h = Math.round(image.height * scale)
const source = createCanvas(w, h)
const ctx = source.getContext('2d')
ctx.drawImage(image, 0, 0, w, h)
const pixels = ctx.getImageData(0, 0, w, h).data
writeFileSync('artifacts/cut-outline-real.rgba', pixels)
const widthMm = 100, heightMm = 100 * h / w
const results = []
for (const spacing of [0, 0.5, 1, 2]) {
  const json = execFileSync('cargo', ['run', '--quiet', '--manifest-path', 'src-tauri/Cargo.toml', '--example', 'cut_outline_qa', '--', 'artifacts/cut-outline-real.rgba', String(w), String(h), String(widthMm), String(heightMm), '50', String(spacing), '0.1'], { encoding: 'utf8' })
  const result = JSON.parse(json)
  writeFileSync(`artifacts/cut-outline-real-${spacing}mm.json`, json)
  results.push({ spacing, result })
}
const canvas = createCanvas(1600, 850), out = canvas.getContext('2d')
out.fillStyle = 'white'; out.fillRect(0, 0, canvas.width, canvas.height)
out.font = '18px sans-serif'; out.fillStyle = '#222'
for (const [i, { spacing, result }] of results.entries()) {
  const ox = i * 400 + 15, oy = 75
  const zoom = 3.65
  out.fillText(`${spacing} mm · ${result.contours[0].points.length} pontos`, ox, 25)
  out.save(); out.translate(ox, oy); out.scale(zoom, zoom)
  out.fillStyle = '#ddd'; out.fillRect(0, 0, widthMm, heightMm)
  out.drawImage(source, 0, 0, widthMm, heightMm)
  out.strokeStyle = '#ef2323'; out.lineWidth = 1.3 / zoom
  out.translate(result.centerXmm - result.widthMm / 2, result.centerYmm - result.heightMm / 2)
  out.beginPath()
  result.contours[0].points.forEach((p, index) => index ? out.lineTo(p.x, p.y) : out.moveTo(p.x, p.y))
  out.closePath(); out.stroke(); out.restore()
  // Enlarged tip to reveal staircase artifacts and offset quality.
  out.save(); out.beginPath(); out.rect(i * 400 + 5, 500, 390, 340); out.clip()
  out.translate(i * 400 + 195, 560); out.scale(16, 16)
  out.translate(-widthMm / 2, 0)
  out.drawImage(source, 0, 0, widthMm, heightMm)
  out.strokeStyle = '#ef2323'; out.lineWidth = 1.3 / 16
  out.translate(result.centerXmm - result.widthMm / 2, result.centerYmm - result.heightMm / 2)
  out.beginPath()
  result.contours[0].points.forEach((p, index) => index ? out.lineTo(p.x, p.y) : out.moveTo(p.x, p.y))
  out.closePath(); out.stroke(); out.restore()
}
writeFileSync('artifacts/cut-outline-real-comparison.png', canvas.toBuffer('image/png'))
console.log(JSON.stringify({ fixture: name, width: w, height: h, transparent: [...pixels].filter((value, i) => i % 4 === 3 && value < 16).length, results: results.map(({ spacing, result }) => ({ spacing, points: result.contours[0].points.length, widthMm: result.widthMm, heightMm: result.heightMm })) }, null, 2))
