#!/usr/bin/env node
/**
 * faiss-node 绿色编译脚本 (Node.js)
 * 无需 CMake, 无需 Visual Studio, 无需 node-gyp
 * 使用 Unity Build + LTO 大幅提升编译速度
 *
 * 用法:
 *   node build.mjs             编译
 *   node build.mjs clean       清理
 *   node build.mjs gen         重新生成 unity 文件
 *   node build.mjs test        仅运行 smoke test
 */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, copyFileSync, statSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE = resolve(__dirname);
const startTime = Date.now();
const OUT = join(BASE, 'out');
const UNI = join(BASE, 'uni');
const OBJ = join(BASE, 'build');

// ---- 查找 llvm-mingw ----
function findLlvmMingw() {
  const candidates = [
    process.env.LLVM_MINGW_DIR,
    join(BASE, 'llvm-mingw'),
    'C:\\llvm-mingw',
    'D:\\llvm-mingw',
  ];
  for (const d of candidates) {
    if (d && existsSync(join(d, 'bin', 'clang++.exe'))) return d;
  }
  // Try PATH
  try {
    const out = execSync('where clang++.exe', { encoding: 'utf8', timeout: 5000 });
    const first = out.trim().split('\r\n')[0];
    if (first) return resolve(dirname(first), '..');
  } catch {}
  return null;
}

const LLVM_DIR = findLlvmMingw();
if (!LLVM_DIR) {
  console.error('[ERROR] 找不到 llvm-mingw');
  console.error('  请设置环境变量 LLVM_MINGW_DIR 或解压到项目目录下的 llvm-mingw/');
  process.exit(1);
}

const CLANGXX = join(LLVM_DIR, 'bin', 'clang++.exe');
const LIBOMP   = join(LLVM_DIR, 'bin', 'libomp.dll');
const LIBCXX   = join(LLVM_DIR, 'bin', 'libc++.dll');
const LIBUNWIND = join(LLVM_DIR, 'bin', 'libunwind.dll');

console.log(`[INFO] llvm-mingw: ${LLVM_DIR}`);

// ---- 固定依赖路径 ----
const PATHS = {
  nodeInc: join(BASE, 'node-v24.16.0', 'include', 'node'),
  openblasLib: join(BASE, 'libopenblas.dll.a'),
  openblasDll: join(BASE, 'libopenblas.dll'),
  openblasInc: join(BASE, 'openblas', 'include'),
  nodeLib: join(BASE, 'libnode.dll.a'),
  nodeAddonApi: join(BASE, 'package', 'node_modules', 'node-addon-api'),
  pkgDir: join(BASE, 'package'),
  faissDir: join(BASE, 'package', 'deps', 'faiss'),
  faissSrc: join(BASE, 'package', 'deps', 'faiss', 'faiss'),
};

// ---- 处理参数 ----
const cmd = process.argv[2] || '';

if (cmd === 'clean') {
  console.log('=== Cleaning ===');
  for (const d of [OUT, OBJ]) { try { rmSync(d, { recursive: true }); } catch {} }
  console.log('Done.');
  process.exit(0);
}

if (cmd === 'gen') {
  console.log('=== Generating unity files ===');
  const { status } = spawnSync('python', ['gen_uni.py'], { stdio: 'inherit', cwd: BASE });
  process.exit(status ?? 0);
}

if (cmd === 'test') {
  smokeTest();
  process.exit(0);
}

// ---- 检查依赖 ----
console.log('\n=== Checking dependencies ===');
const checks = [
  [CLANGXX, 'clang++'],
  [join(PATHS.nodeInc, 'node.h'), 'node headers'],
  [PATHS.openblasLib, 'openblas import lib'],
  [join(PATHS.openblasInc, 'cblas.h'), 'openblas headers'],
  [PATHS.nodeLib, 'node import lib'],
  [join(PATHS.nodeAddonApi, 'napi.h'), 'node-addon-api'],
  [join(UNI, '_faiss_base.cpp'), 'unity base'],
  [join(UNI, '_faiss_binding.cpp'), 'unity binding'],
];
for (const [path, label] of checks) {
  if (!existsSync(path)) {
    console.error(`  [MISS] ${label} -- ${path}`);
    process.exit(1);
  }
  console.log(`  [OK] ${label}`);
}

// ---- 创建目录 ----
for (const d of [OUT, OBJ]) { mkdirSync(d, { recursive: true }); }

// ---- 编译参数 ----
const INCLUDES = [
  '-I', '.',
  '-I', PATHS.faissDir,
  '-I', PATHS.nodeInc,
  '-I', PATHS.openblasInc,
  '-I', PATHS.nodeAddonApi,
  '-I', join(PATHS.pkgDir, 'src'),
];

const COMMON_DEFS = '-DNDEBUG -DNAPI_VERSION=6 -DFINTEGER=int -DFAISS_MAIN_LIB -D_WIN32_WINNT=0xA00'.split(' ');
const CXX_BASE = ['-std=c++17', '-O3', '-flto=full', '-fopenmp', ...COMMON_DEFS, '-msse4', '-w'];
const CXX_AVX2 = ['-std=c++20', '-O3', '-flto=full', '-fopenmp', ...COMMON_DEFS, '-DCOMPILE_SIMD_AVX2', '-mavx2', '-mfma', '-mf16c', '-mpopcnt', '-w'];
const CXX_AVX512 = ['-std=c++20', '-O3', '-flto=full', '-fopenmp', ...COMMON_DEFS, '-DCOMPILE_SIMD_AVX2', '-DCOMPILE_SIMD_AVX512', '-mavx2', '-mfma', '-mf16c', '-mavx512f', '-mavx512cd', '-mavx512vl', '-mavx512dq', '-mavx512bw', '-mpopcnt', '-w'];

// ---- 编译 ----
const objFiles = [];
let step = 0;

function compile(src, out, flags) {
  const args = ['-c', ...INCLUDES, ...flags, src, '-o', out];
  const r = spawnSync(CLANGXX, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`Compilation failed: ${src}`);
  objFiles.push(out);
}

console.log('\n=== Compiling ===');

// [1] Base unity (~109 files in 1 TU)
step++;
console.log(`[${step}] Base sources (unity build) ...`);
compile(join(UNI, '_faiss_base.cpp'), join(OBJ, '_faiss_base.o'), CXX_BASE);

// [2] Binding unity (1 file)
step++;
console.log(`[${step}] N-API binding ...`);
compile(join(UNI, '_faiss_binding.cpp'), join(OBJ, '_faiss_binding.o'), CXX_BASE);

// [3] Conflict unity files
step++;
console.log(`[${step}] Conflict groups ...`);
for (const f of readdirSync(UNI)) {
  if (f.startsWith('_faiss_conflict') && f.endsWith('.cpp')) {
    const name = f.replace('.cpp', '');
    compile(join(UNI, f), join(OBJ, `${name}.o`), CXX_BASE);
  }
}

// [4] AVX2 SIMD files (individual)
step++;
const avx2List = join(UNI, '_faiss_avx2.list');
if (existsSync(avx2List)) {
  console.log(`[${step}] AVX2 SIMD files (individual) ...`);
  const files = readFileSync(avx2List, 'utf8').trim().split('\n').filter(Boolean);
  files.forEach((f, i) => {
    const src = join(PATHS.faissSrc, f);
    compile(src, join(OBJ, `avx2_${i}.o`), CXX_AVX2);
  });
  console.log(`       ${files.length} files compiled`);
}

// [5] AVX512 SIMD files (individual)
step++;
const avx512List = join(UNI, '_faiss_avx512.list');
if (existsSync(avx512List)) {
  console.log(`[${step}] AVX512 SIMD files (individual) ...`);
  const files = readFileSync(avx512List, 'utf8').trim().split('\n').filter(Boolean);
  files.forEach((f, i) => {
    const src = join(PATHS.faissSrc, f);
    compile(src, join(OBJ, `avx512_${i}.o`), CXX_AVX512);
  });
  console.log(`       ${files.length} files compiled`);
}

// ---- Link ----
console.log('\n=== Linking faiss-node.node ===');
const linkArgs = [
  '-shared', '-flto=full', '-fopenmp', '-O3',
  '-Wl,-s,--no-insert-timestamp',
  ...objFiles,
  PATHS.nodeLib,
  PATHS.openblasLib,
  '-o', join(OUT, 'faiss-node.node'),
];
const linkR = spawnSync(CLANGXX, linkArgs, { stdio: 'inherit' });
if (linkR.status !== 0) {
  console.error('[ERROR] Link failed!');
  process.exit(1);
}
console.log('       [OK] faiss-node.node');

// ---- Copy runtime DLLs ----
console.log('\n=== Copying runtime DLLs ===');
function copyDll(src, name) {
  if (existsSync(src)) {
    copyFileSync(src, join(OUT, basename(src)));
    console.log(`       ${name}`);
    return true;
  }
  console.log(`       [WARN] ${name} not found`);
  return false;
}
copyDll(PATHS.openblasDll, 'libopenblas.dll');
copyDll(LIBOMP, 'libomp.dll');
copyDll(LIBCXX, 'libc++.dll');
copyDll(LIBUNWIND, 'libunwind.dll');

// ---- Copy JS/TS files ----
const indexJs = join(PATHS.pkgDir, 'lib', 'index.js');
const indexDts = join(PATHS.pkgDir, 'lib', 'index.d.ts');
if (existsSync(indexJs)) copyFileSync(indexJs, join(OUT, 'index.js'));
if (existsSync(indexDts)) copyFileSync(indexDts, join(OUT, 'index.d.ts'));

const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
console.log(`\n========================================`);
console.log(` Build complete! (${elapsed}s)`);
console.log(` Output: ${OUT}`);
console.log(` ========================================`);

// ---- Smoke test ----
smokeTest();

// ============================================================
function smokeTest() {
  const nodeExe = process.env.NODE_EXE_NT || findInPath('node.exe') || findInPath('node');
  if (!nodeExe) {
    console.log('[INFO] node.exe not found, skipping smoke test');
    return;
  }
  console.log('\n=== Smoke test ===');
  const testScript = `const faiss = require('${OUT.replace(/\\/g, '/')}/faiss-node.node'); const idx = new faiss.IndexFlatL2(4); idx.add([1,2,3,4, 5,6,7,8]); const r = idx.search([1,1,1,1], 2); console.log('  labels:', [...r.labels].slice(0,2).join(', ')); console.log('  OK');`;
  const env = { ...process.env, PATH: `${OUT};${join(LLVM_DIR, 'bin')};${process.env.PATH}` };
  const r = spawnSync(nodeExe, ['-e', testScript], { stdio: 'inherit', env });
  if (r.status !== 0) {
    console.error(`[WARN] Smoke test failed (exit ${r.status})`);
  }
}

function findInPath(exe) {
  try {
    const out = execSync(`where ${exe}`, { encoding: 'utf8', timeout: 5000 });
    return out.trim().split('\r\n')[0] || null;
  } catch { return null; }
}
