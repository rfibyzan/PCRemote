#!/usr/bin/env bash
# Minimal static ffmpeg.exe for PC Remote, cross-compiled on Linux (mingw-w64).
# Only what runtime/agent uses:
#   screen : ddagrab (lavfi) / gdigrab -> hwdownload,format,scale -> H.264/HEVC -> FLV on stdout
#   encoder: hevc_nvenc, hevc_qsv, h264_nvenc, h264_qsv (libvpl), h264_amf, libx264 (fallback)
#   probe  : lavfi color -> encoder -> null
#   webcam : dshow -> scale -> mjpeg -> image2pipe
#   sound  : s16le on stdin -> libopus -> Ogg on stdout
# Needs: x86_64-w64-mingw32-gcc/g++, nasm, cmake, make, pkg-config, git, curl.
# Output: $OUT/ffmpeg.exe (default ./out/ffmpeg.exe)
set -euo pipefail

FFMPEG_VER="${FFMPEG_VER:-7.1.1}"
X264_REF="${X264_REF:-stable}"
NVHDR_REF="${NVHDR_REF:-n12.2.72.0}"
AMF_REF="${AMF_REF:-v1.4.36}"
VPL_REF="${VPL_REF:-v2.15.0}"
OPUS_VER="${OPUS_VER:-1.5.2}"
OPUS_SHA256="${OPUS_SHA256:-65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1}"
JOBS="${JOBS:-$(nproc)}"

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-$HERE/work}"
OUT="${OUT:-$HERE/out}"
PREFIX="$WORK/prefix"
HOST=x86_64-w64-mingw32
mkdir -p "$WORK" "$OUT" "$PREFIX/include" "$PREFIX/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig"
cd "$WORK"

# --- x264 (static, 8-bit) ---
if [ ! -f "$PREFIX/lib/libx264.a" ]; then
  [ -d x264 ] || git clone -q --depth 1 -b "$X264_REF" https://code.videolan.org/videolan/x264.git
  (cd x264 && ./configure --host=$HOST --cross-prefix=$HOST- --prefix="$PREFIX" \
      --enable-static --disable-cli --disable-opencl --bit-depth=8 --chroma-format=420 \
      --disable-avs --disable-swscale --disable-lavf --disable-ffms --disable-gpac --disable-lsmash \
    && make -j"$JOBS" && make install)
fi

# --- NVENC headers (header only, loads nvEncodeAPI64.dll at runtime) ---
if [ ! -f "$PREFIX/lib/pkgconfig/ffnvcodec.pc" ]; then
  [ -d nv-codec-headers ] || git clone -q --depth 1 -b "$NVHDR_REF" https://github.com/FFmpeg/nv-codec-headers.git
  make -C nv-codec-headers PREFIX="$PREFIX" install
fi

# --- AMF headers (header only, loads amfrt64.dll at runtime) ---
if [ ! -d "$PREFIX/include/AMF" ]; then
  [ -d AMF ] || { git clone -q --depth 1 --filter=blob:none --sparse -b "$AMF_REF" https://github.com/GPUOpen-LibrariesAndSDKs/AMF.git \
    && git -C AMF sparse-checkout set amf/public/include; }
  mkdir -p "$PREFIX/include/AMF" && cp -r AMF/amf/public/include/* "$PREFIX/include/AMF/"
fi

# --- CMake toolchain (libvpl, opus) ---
cat > "$WORK/mingw.cmake" <<EOF
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_C_COMPILER $HOST-gcc)
set(CMAKE_CXX_COMPILER $HOST-g++)
set(CMAKE_RC_COMPILER $HOST-windres)
set(CMAKE_FIND_ROOT_PATH /usr/$HOST $PREFIX)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
EOF

# --- libvpl dispatcher (Intel Quick Sync, loads the Intel runtime at runtime) ---
if [ ! -f "$PREFIX/lib/pkgconfig/vpl.pc" ]; then
  [ -d libvpl ] || git clone -q --depth 1 -b "$VPL_REF" https://github.com/intel/libvpl.git
  cmake -S libvpl -B libvpl/build -DCMAKE_TOOLCHAIN_FILE="$WORK/mingw.cmake" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$PREFIX" -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_EXAMPLES=OFF \
    -DBUILD_TOOLS=OFF -DINSTALL_EXAMPLES=OFF -DINSTALL_DEV=ON -DBUILD_EXPERIMENTAL=OFF
  cmake --build libvpl/build -j"$JOBS"
  cmake --install libvpl/build
  # Static dispatcher pulls in the C++ runtime and ole32/advapi32 on Windows.
  sed -i 's/^Libs: \(.*\)$/Libs: \1 -lstdc++ -lole32 -luuid -ladvapi32/' "$PREFIX/lib/pkgconfig/vpl.pc"
fi

# --- opus (static): PC sound ---
if [ ! -f "$PREFIX/lib/pkgconfig/opus.pc" ]; then
  [ -f "opus-$OPUS_VER.tar.gz" ] || curl -fsSL -o "opus-$OPUS_VER.tar.gz" "https://github.com/xiph/opus/releases/download/v$OPUS_VER/opus-$OPUS_VER.tar.gz"
  echo "$OPUS_SHA256  opus-$OPUS_VER.tar.gz" | sha256sum -c -
  rm -rf "opus-$OPUS_VER" && tar xf "opus-$OPUS_VER.tar.gz"
  # Stack protector and fortify would pull in libssp.
  cmake -S "opus-$OPUS_VER" -B "opus-$OPUS_VER/build" -DCMAKE_TOOLCHAIN_FILE="$WORK/mingw.cmake" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$PREFIX" -DCMAKE_INSTALL_LIBDIR=lib -DOPUS_BUILD_SHARED_LIBRARY=OFF -DOPUS_BUILD_TESTING=OFF \
    -DOPUS_BUILD_PROGRAMS=OFF -DOPUS_STACK_PROTECTOR=OFF -DOPUS_FORTIFY_SOURCE=OFF
  cmake --build "opus-$OPUS_VER/build" -j"$JOBS"
  cmake --install "opus-$OPUS_VER/build"
fi

# --- ffmpeg ---
[ -f "ffmpeg-$FFMPEG_VER.tar.gz" ] || curl -fsSL -o "ffmpeg-$FFMPEG_VER.tar.gz" "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VER.tar.gz"
rm -rf "ffmpeg-$FFMPEG_VER" && tar xf "ffmpeg-$FFMPEG_VER.tar.gz"
cd "ffmpeg-$FFMPEG_VER"
./configure \
  --prefix="$PREFIX" --target-os=mingw32 --arch=x86_64 --cross-prefix=$HOST- --pkg-config=pkg-config \
  --pkg-config-flags=--static --enable-static --disable-shared \
  --extra-cflags="-I$PREFIX/include" --extra-ldflags="-L$PREFIX/lib -static -static-libgcc -static-libstdc++" \
  --enable-gpl --disable-autodetect --disable-everything --disable-debug --disable-doc \
  --disable-ffprobe --disable-ffplay --disable-network \
  --enable-avdevice --enable-avfilter --enable-swscale \
  --enable-w32threads --enable-d3d11va --enable-dxva2 \
  --enable-ffnvcodec --enable-nvenc --enable-amf --enable-libvpl --enable-libx264 --enable-libopus \
  --enable-encoder=hevc_nvenc,hevc_qsv,h264_nvenc,h264_amf,h264_qsv,libx264,mjpeg,rawvideo,wrapped_avframe,libopus \
  --enable-decoder=mjpeg,rawvideo,wrapped_avframe,bmp,pcm_s16le \
  --enable-demuxer=pcm_s16le \
  --enable-parser=h264,hevc,mjpeg \
  `# hevc parser only to link aom_film_grain.o (ffmpeg 7.1 h2645_sei bug)` \
  --enable-indev=gdigrab,dshow,lavfi \
  --enable-filter=ddagrab,hwdownload,hwupload,format,scale,null,color,fps,setpts,copy,trim,buffer,buffersink,abuffer,abuffersink,anull,aformat,aresample \
  --enable-muxer=flv,image2pipe,mjpeg,null,rawvideo,ogg \
  --enable-protocol=pipe,file
make -j"$JOBS" ffmpeg.exe
$HOST-strip -s ffmpeg.exe
cp ffmpeg.exe "$OUT/ffmpeg.exe"
ls -l "$OUT/ffmpeg.exe"
