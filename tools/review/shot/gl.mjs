// Chromium WebGL backend for the headless renders.
// Default: the machine's GPU through ANGLE on Vulkan (RTX 3060 Ti). GL=gpu for ANGLE on EGL,
// GL=swiftshader for the CPU renderer (what the old 2-CPU machine used; slow, but needs no GPU).
// Why not EGL (the default until 2026-12-08): headless ANGLE/EGL on this NVIDIA driver randomly drops the last
// draws of a frame from canvas readbacks — ~2 % of grabbed frames lost the broadleaf tree crowns (they are drawn
// late), so tour renders differed run to run (mean |diff| 3.6 vs 1.6 on Vulkan). flicker.mjs measures it.
const MODES = {
  gpu: ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu', '--enable-webgl'],
  vulkan: ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu', '--enable-webgl'],
  swiftshader: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
};
export const GL_MODE = process.env.GL || 'vulkan';
export const GL_ARGS = MODES[GL_MODE] || MODES.gpu;
