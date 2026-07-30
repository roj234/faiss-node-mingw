# faiss-node 绿色编译 (Windows + llvm-mingw)

在 Windows 上**无需 CMake、无需 Visual Studio、无需 MSBuild**，纯绿色编译 [faiss-node](https://github.com/ewfian/faiss-node) 原生模块。

## 为什么这么快？

1. **无 CMake 开销** - 直接用 clang 编译，跳过 cmake configure + generate 阶段
2. **Unity Build** - 100+ 个 .cpp 文件合并为少量 translation unit，避免重复解析头文件
3. **LTO (Link-Time Optimization)** - `-flto=full` 让编译器做跨模块优化
4. **并行编译** - SIMD 文件单独编译，充分利用多核

相比 CMake 方式（逐个编译 150+ .cpp，再链接）的 15 分钟，Unity 编译只需要 ~4 分钟，而且体积 -60%。

## 前置准备

### 1. 下载 llvm-mingw

- **GitHub Releases**: https://github.com/mstorsjo/llvm-mingw/releases
- **推荐下载**: `llvm-mingw-<version>-ucrt-x86_64.zip`

解压后放到任意位置，设置环境变量或放到本项目目录下的 `llvm-mingw/`。

### 2. 可选：设置环境变量

| 变量 | 用途 | 默认 |
|------|------|------|
| `LLVM_MINGW_DIR` | llvm-mingw 根目录 | 自动检测 `./llvm-mingw/`, `C:/llvm-mingw/`, `D:/llvm-mingw/`, PATH |
| `NODE_EXE_NT` | node.exe 路径 (smoke test) | PATH 中查找 |

## 使用方法

```bash
cd package

# 安装 node-addon-api
npm i

cd deps

# 克隆我的 fork
git clone https://github.com/roj234/faiss-mingw faiss

cd ..

# 1. 生成 unity 文件
node build.mjs gen

# 2. 编译
node build.mjs

# 3. 清理
node build.mjs clean
```

输出在 `out/` 目录：
```
out/
├── faiss-node.node    # 编译好的原生模块
├── libopenblas.dll    # 运行时依赖
├── libomp.dll         # OpenMP 运行时
├── libc++.dll         # C++ 运行时 (llvm-mingw)
├── libunwind.dll      # 栈回溯库 (llvm-mingw)
├── index.js
└── index.d.ts
```

## 编译原理

### Unity Build (合并编译)

传统 CMake 方式：每个 `.cpp` 单独编译 (150+ 次编译器调用)

Unity Build 方式：
- `gen_uni.py` 扫描所有 `.cpp` 文件
- 将不冲突的文件合并为少量 translation unit
- 冲突文件（同名函数、模板实例化顺序问题）单独处理

### 编译流程

```
126 个基类 .cpp  ──→ _faiss_base.cpp (1 TU)
 1 个 N-API 绑定 ──→ _faiss_binding.cpp (1 TU)
 8 个冲突文件    ──→ _faiss_conflict*.cpp (8 TU)
14 个 AVX2 SIMD  ──→ 逐个编译 (14 TU)
16 个 AVX512 SIMD ──→ 逐个编译 (16 TU)
                            │
                    ┌───────┘
                    ▼
            链接 (-flto=full)
                    │
                    ▼
            faiss-node.node
```

### 对 faiss 源码的修复

Unity build 暴露了 faiss 源码中的一些重复定义，我们做了以下修复：

1. **`roundup` 函数** - 8 个文件各自定义 `inline size_t roundup(...)`，合并到 `utils/utils.h`
2. **`sync_d` 函数** - 3 个文件各自定义，合并到 `impl/IndexUtils.h`
3. **`translate_labels` 函数** - 2 个文件各自定义，合并到 `impl/IndexUtils.h`
4. **跳过不适用的文件** - `OnDiskInvertedLists.cpp`(需要 sys/mman.h), SVS 相关文件, ARM/RISC-V SIMD 文件

## 项目结构

```
faiss-mingw/
├── build.mjs              # 编译脚本 (Node.js, 替代 CMake)
├── gen_uni.py             # Unity 文件生成器
├── uni/                   # 自动生成的 unity 文件
│   ├── _faiss_base.cpp
│   ├── _faiss_binding.cpp
│   ├── _faiss_conflict*.cpp
│   ├── _faiss_avx2.list
│   └── _faiss_avx512.list
├── node-v24.16.0/         # Node.js 头文件
│   └── include/node/
├── openblas/              # OpenBLAS 头文件
│   └── include/
├── libopenblas.dll        # OpenBLAS 运行时
├── libopenblas.dll.a      # OpenBLAS MinGW 导入库
├── libnode.dll.a          # Node.js MinGW 导入库 (从 node.exe 生成)
├── package/               # faiss-node 源码
│   ├── deps/faiss/        # FAISS C++ 库
│   ├── src/faiss.cc       # N-API 绑定
│   └── node_modules/node-addon-api/
├── build/             # 编译中间产物 (.o)
└── out/                   # 最终输出
```

## License

CC0

## 猜你喜欢

- [使用 llvm-mingw 编译 llama.cpp 和 stable-diffusion.cpp](https://github.com/roj234/aimake)
