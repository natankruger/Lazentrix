import { copyFileSync, readFileSync } from 'node:fs'

const { productName, version } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).package
if (version !== process.env.npm_package_version) {
  throw new Error('Confira as versões em package.json e src-tauri/tauri.conf.json.')
}

const source = `src-tauri/target/release/${productName}.exe`
const binary = readFileSync(source)
for (const file of [`${productName}-v${version}.exe`, `${productName}.exe`]) {
  copyFileSync(source, file)
  if (!readFileSync(file).equals(binary)) throw new Error(`Cópia divergente em ${file}`)
  console.log(`Executável verificado: ${file}`)
}
