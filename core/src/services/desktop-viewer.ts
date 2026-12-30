import { createHash } from 'node:crypto'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { KASMVNC_VERSION } from './desktop-install.js'

/*
 * The Linux desktop's viewer: the page KasmVNC serves from the sandbox, some
 * 750 KB of it, the same files on every system. Fetched from there each time,
 * it came the whole way from the sandbox through core, uncompressed, and as a
 * link's path has its ticket in it, no browser could keep any of it.
 *
 * So core keeps a copy of its own: taken from the first sandbox that serves
 * each file, only if it's exactly the file KasmVNC published (its SHA-256, below),
 * as a sandbox could serve anything. From then on it's sent from here,
 * compressed, and all but the page itself under a path without a ticket, which
 * browsers keep for good.
 */

/** Each file the page loads, and its SHA-256. For another version, list these again (its www folder). */
export const VIEWER_FILES: Record<string, string> = {
  'assets/368_kasm_logo_only_120x120-OBzzwR2X.png': 'd933db027ad8023d3fec856b75099c76e4bdc6a5eed02a3596b0c5bdce3a9387',
  'assets/368_kasm_logo_only_144x144-BgTuajkJ.png': 'de819ee24fb1180c81fe24d493e04d2f1f4423d1ad3f6494e2b7b507fd5d5cca',
  'assets/368_kasm_logo_only_152x152-CsfgDf06.png': 'caaea83bba9d00de5f9724e3ae7917d31069c859872c5c99eedad8556c6294ee',
  'assets/368_kasm_logo_only_16x16-BfyYpHuV.png': '030b8464c9259015738a595dcad4b640bfbc84a45af932fff8005aec3309623b',
  'assets/368_kasm_logo_only_192x192-5ckMOqv_.png': '5690108f9f672693ed34276bed849ee2352d2c4444f32a65c6f7d1e0130da0b3',
  'assets/368_kasm_logo_only_24x24-D7jg-XCq.png': '38614d78f6996cfca05b50d2b0a8f1079e12a914840ea93d7cfa2ce0c9203f97',
  'assets/368_kasm_logo_only_32x32-ig-uDAV_.png': 'a4274535e15bed875d7537b2c99a4e8c469e7ba2affb90bc96d182231c8c52de',
  'assets/368_kasm_logo_only_48x48-BZGnQuRf.png': '4d03e02992c77968c6b8c6473e26e9d8ff99b1a1d5bdd28efd9116e203ac7848',
  'assets/368_kasm_logo_only_60x60-C4pNA9Lt.png': 'ca7e30b4c9420e12e1458ca13d2687bbb705a3b19c6b133cff50dea931f619a7',
  'assets/368_kasm_logo_only_64x64-DEs5-x8M.png': 'e914e10da6ce235fd6704ff7d4e06528fbf2d4ddc157c54458a7638dcfd74664',
  'assets/368_kasm_logo_only_72x72-CXHOWvXW.png': '3110423e4afbd76ca224f61ca2e35a0d9daa03b231e2681334e7f5c1f775c7e2',
  'assets/368_kasm_logo_only_76x76-Ccs75TQ1.png': 'cda759f87c244f77596fda13270b52c2f42be073b918f1f15e3236771c17249c',
  'assets/368_kasm_logo_only_96x96-D6HQQbGv.png': '2ffb76445ca895c6c4d11468fbc840782525b0916bca67ddb9d52433d97a4b87',
  'assets/bell-Bd8kEWkF.mp3': 'c8fa1cee36d6e0c0a11d09ad836079178253ca7a6cbdc059cd5b99ba25d20dd1',
  'assets/bell-BmA9-LrF.oga': '7bb1ae73f3db55d99ea1826f114ce161002ac71879ad4649d9e001bc4efb1bdc',
  'assets/ctrl-DWDnpgzu.svg': '025fd57dfac68c3a7319547b3fefc2ecddf95372f0ff1ae7513e1daf54ea8f39',
  'assets/decoder-D4K3-zqk.js': '94e1f16a34264422622b90839f52fff3cab206b378ebee80fb12ede239448088',
  'assets/disconnect-BEcDH18f.svg': 'c45ea31510f9d4fafe659e111a98cbef357f5734bfd206ff93020a2ee84073cd',
  'assets/drag-BAMk-8Cy.svg': 'd2d93f1708af4101f265202901dda2a97d0b0b6b1da953b613ddf333a5e6444f',
  'assets/esc-DBerPpvV.svg': 'dec7fae5b8c8b896477fc883665afea8b90a127d5bb4726ad4c63f379585bf48',
  'assets/handle_bg-YkRQCoNH.svg': '3182137766268f9f3bc09dfc54641b082c2d729d1b53b18890fdcbcb3dd3d852',
  'assets/keyboard-XAYSNaxM.svg': '972aee889a350a32ba52e4fb6a02365bf0a621f7d5928aadae400ad20b755a72',
  'assets/Orbitron700-CZNJeYVv.ttf': '961f73310e1006c3a91482349466684d2f2b6b2395ad46769bfb2c2ab2535cdd',
  'assets/Orbitron700-DI3tXiXq.woff': '014dbca522dec17453fde78412d4f2295bb7293b24e1130b9a2f668c237aa943',
  'assets/port-relay-worker-DKkhJcwC.js': '74561aa03fefcc5c01572e1a00bfa2cf6687b0b69f25c7f33d5f93dd9297dab6',
  'assets/splash-D03O8R4K.jpg': 'ab4728e7fafc8db7333e5a331ded31109ac304f4ed6f39263f3c8977432e721f',
  'assets/toggleextrakeys-CmGlT_ei.svg': 'ad3e3791d9211fe908fffdce34978c2e63543db93a68ae6407941be2fe6a17fd',
  'assets/ui-DKMQOe2K.js': '7f4a6878b8ce8d714869cd4c8fdd4dc4924e69904d613f7153d9515efae6e066',
  'assets/ui-PaSsnzBa.css': '9345fc59f08ac4da50f5b8136db4d7f7b08cda872f93b70c1ad53548af705090',
  'package.json': '46d22ee588344de3521fced379b0862bd56d825e5c17b88e58e9104cfd4137ed',
  'vnc.html': '350d32caa813966c67b1469b0c78914c29f9779e9e0320080c2b8c3d550be800',
}

const PAGE = 'vnc.html'
/** Of one file, compressed: more isn't one of these. */
export const MAX_VIEWER_FILE_BYTES = 2 * 1024 * 1024
/** After a link's ticket, where the page is; and on its own, where the rest of it is. */
const FOLDER = `/viewer/${KASMVNC_VERSION}/`
const SHARED = `/_desktop${FOLDER}`
export const VIEWER_PAGE = `${FOLDER}${PAGE}`
/** What the start script finds the page to be, when it's the one kept here. */
export const VIEWER_SHA256 = VIEWER_FILES[PAGE]!

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  ttf: 'font/ttf',
  woff: 'font/woff',
  mp3: 'audio/mpeg',
  oga: 'audio/ogg',
}
/** The others are compressed as they are. */
const COMPRESSED = new Set(['html', 'js', 'css', 'json', 'svg', 'ttf'])

export interface ViewerFile {
  type: string
  plain: Buffer
  br?: Buffer
  gzip?: Buffer
}
const kept = new Map<string, ViewerFile>()

/** The viewer's file a path under a link's ticket is for, or one without a ticket, or null. */
export const viewerFileName = (path: string) => {
  const bare = path.split('?')[0]!
  const name = bare.startsWith(FOLDER) ? bare.slice(FOLDER.length) : bare.startsWith(SHARED) ? bare.slice(SHARED.length) : null
  return name !== null && Object.hasOwn(VIEWER_FILES, name) ? name : null
}

/** Where a path is in the sandbox: what's asked for beside the page, but isn't kept here (its other languages), is there. */
export const pathInSandbox = (path: string) => (path.startsWith(FOLDER) ? path.slice(FOLDER.length - 1) : path)

/** Whether a path needs no ticket: the published files, which say nothing of anyone. */
export const isSharedViewerFile = (path: string) => path.startsWith(`${SHARED}assets/`) && viewerFileName(path) !== null

export const keptViewerFile = (name: string) => kept.get(name) ?? null

/** Keeps a file a sandbox served, if it's the published one. */
export const keepViewerFile = (name: string, body: Buffer): ViewerFile | null => {
  if (createHash('sha256').update(body).digest('hex') !== VIEWER_FILES[name]) return null
  const extension = name.slice(name.lastIndexOf('.') + 1)
  // The page asks for everything beside it: under the path browsers can keep.
  const plain = name === PAGE ? Buffer.from(body.toString('utf8').replaceAll('"./assets/', `"${SHARED}assets/`)) : body
  const file: ViewerFile = { type: TYPES[extension] ?? 'application/octet-stream', plain }
  if (COMPRESSED.has(extension)) {
    file.gzip = gzipSync(plain, { level: 9 })
    file.br = brotliCompressSync(plain, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length },
    })
  }
  kept.set(name, file)
  return file
}

/** How a file is sent: its headers, and the smallest body the browser takes. */
export const viewerResponse = (name: string, file: ViewerFile, acceptEncoding: string | undefined) => {
  const accepts = (encoding: string) => new RegExp(`(^|[,\\s])${encoding}($|[,;\\s])`).test(acceptEncoding ?? '')
  const [encoding, body] =
    file.br && accepts('br') ? ['br', file.br] : file.gzip && accepts('gzip') ? ['gzip', file.gzip] : [null, file.plain]
  return {
    body,
    headers: {
      'content-type': file.type,
      'content-length': String(body.length),
      vary: 'accept-encoding',
      // The page and what it reads beside itself are under a ticket: asked for again.
      'cache-control': name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
      ...(encoding && { 'content-encoding': encoding }),
    },
  }
}
