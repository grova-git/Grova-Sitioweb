import { Mesh, Program, Renderer, Texture, Triangle } from "ogl";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const VERTEX_GLSL = /* glsl */ `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

const CORE_UNIFORMS = /* glsl */ `
uniform vec2 uResolution;
uniform float uPixelRatio;
uniform float uTime;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform sampler2D uImage;
uniform vec2 uImageSize;
uniform float uHasImage;
`;

const GLSL_NOISE = /* glsl */ `
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy) * 2.0 - 1.0;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash22(i), f);
  float b = dot(hash22(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(hash22(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(hash22(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
mat2 rot2(float a) {
  float s = sin(a);
  float c = cos(a);
  return mat2(c, -s, s, c);
}
vec3 toLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 toGamma(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
`;

const SILK_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
${CORE_UNIFORMS}
uniform vec4 uColor;
uniform vec4 uSecondary;
uniform vec4 uSheenColor;
uniform float uSheen;
uniform float uScale;
uniform float uDepth;
uniform float uSoftness;
uniform float uAngle;
uniform float uSpeed;
out vec4 fragColor;
${GLSL_NOISE}

// Height of the cloth: long folds running along x. A slow, low-frequency
// noise bends their phase so the crests swing and gather instead of repeating.
float cloth(vec2 p, float t) {
  float bend = gnoise(p * vec2(0.28, 0.4) + vec2(t * 0.04, -t * 0.03)) * 4.0;
  bend += gnoise(p * vec2(0.6, 0.7) + vec2(-t * 0.05, t * 0.04) + 7.3) * 1.2;
  float h = sin(p.y * 2.4 + bend + t * 0.2) * 0.5;
  h += sin(p.y * 1.3 - p.x * 0.35 + bend * 0.7 - t * 0.13) * 0.5;
  return h;
}

void main() {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0) * max(uScale, 0.05) * 3.0;
  p = rot2(radians(uAngle)) * p;
  float t = uTime * uSpeed;

  float e = 0.004 * max(uScale, 0.05);
  float h = cloth(p, t);
  float hx = cloth(p + vec2(e, 0.0), t);
  float hy = cloth(p + vec2(0.0, e), t);
  float depth = mix(0.08, 0.7, clamp(uDepth, 0.0, 1.0));
  vec3 n = normalize(vec3(-(hx - h) / e * depth, -(hy - h) / e * depth, 1.0));

  vec3 light = normalize(vec3(-0.35, 0.55, 0.75));
  float diffuse = clamp(dot(n, light), 0.0, 1.0);
  // Satin catches light in a broad band, so the highlight uses a low,
  // softness-controlled exponent plus a faint rim along the crests.
  vec3 halfVector = normalize(light + vec3(0.0, 0.0, 1.0));
  float soft = clamp(uSoftness, 0.0, 1.0);
  float spec = pow(clamp(dot(n, halfVector), 0.0, 1.0), mix(90.0, 10.0, soft));
  float rim = pow(1.0 - clamp(n.z, 0.0, 1.0), 1.5);

  vec2 dir = rot2(radians(uAngle)) * vec2(0.0, 1.0);
  float blend = smoothstep(-0.7, 0.7, dot((uv - 0.5) * vec2(aspect, 1.0), dir) + h * 0.15);
  vec3 base = mix(toLinear(uColor.rgb), toLinear(uSecondary.rgb), blend);
  float alpha = mix(uColor.a, uSecondary.a, blend);

  vec3 shade = base * mix(0.35, 1.25, diffuse * diffuse);
  shade += toLinear(uSheenColor.rgb) * (spec * 0.8 + rim * 0.12) * clamp(uSheen, 0.0, 1.0);
  fragColor = vec4(clamp(toGamma(shade), 0.0, 1.0), alpha);
}
`;

let colorProbe: CanvasRenderingContext2D | null = null;

function resolveCssColor(container: HTMLElement, value: string): [number, number, number, number] {
  const probe = document.createElement("span");
  probe.style.color = value;
  probe.style.display = "none";
  container.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  container.removeChild(probe);

  if (!colorProbe) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    colorProbe = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!colorProbe) return [0, 0, 0, 1];

  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = "#000";
  colorProbe.fillStyle = computed;
  colorProbe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = colorProbe.getImageData(0, 0, 1, 1).data;
  const alpha = a / 255;
  if (alpha === 0) return [0, 0, 0, 0];

  return [r / 255 / alpha, g / 255 / alpha, b / 255 / alpha, alpha].map((channel) =>
    Math.min(1, channel),
  ) as [number, number, number, number];
}

function readNumberAttr(el: HTMLElement, name: string, fallback: number): number {
  const raw = el.dataset[name];
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function mountSilkCanvas(container: HTMLElement): () => void {
  if (container.dataset.silkMounted === "true") {
    return () => {};
  }
  container.dataset.silkMounted = "true";

  const color = container.dataset.color || "#0F0F0F";
  const secondaryColor = container.dataset.secondaryColor || color;
  const sheenColor = container.dataset.sheenColor || "#F4600C";
  const sheen = readNumberAttr(container, "sheen", 0.45);
  const scale = readNumberAttr(container, "scale", 1);
  const depth = readNumberAttr(container, "depth", 0.5);
  const softness = readNumberAttr(container, "softness", 0.6);
  const angle = readNumberAttr(container, "angle", -18);
  const speed = readNumberAttr(container, "speed", 1);
  const paused = container.dataset.paused === "true";

  let renderer: Renderer;
  try {
    renderer = new Renderer({
      webgl: 2,
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
    });
  } catch {
    return () => {};
  }

  const gl = renderer.gl;
  if (!gl || !renderer.isWebgl2) {
    return () => {};
  }
  gl.clearColor(0, 0, 0, 0);

  const canvas = gl.canvas as HTMLCanvasElement;
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.pointerEvents = "none";
  container.appendChild(canvas);

  const emptyImage = new Texture(gl, {
    generateMipmaps: false,
    minFilter: gl.LINEAR,
    magFilter: gl.LINEAR,
    width: 1,
    height: 1,
  });

  const uniforms: Record<string, { value: unknown }> = {
    uResolution: { value: [1, 1] },
    uPixelRatio: { value: 1 },
    uTime: { value: 0 },
    uPointer: { value: [-1e4, -1e4] },
    uPointerStrength: { value: 0 },
    uImage: { value: emptyImage },
    uImageSize: { value: [1, 1] },
    uHasImage: { value: 0 },
    uColor: { value: resolveCssColor(container, color) },
    uSecondary: { value: resolveCssColor(container, secondaryColor) },
    uSheenColor: { value: resolveCssColor(container, sheenColor) },
    uSheen: { value: sheen },
    uScale: { value: scale },
    uDepth: { value: depth },
    uSoftness: { value: softness },
    uAngle: { value: angle },
    uSpeed: { value: speed },
  };

  let program: Program;
  try {
    program = new Program(gl, {
      vertex: VERTEX_GLSL,
      fragment: SILK_FRAGMENT,
      uniforms,
      transparent: false,
      depthTest: false,
      depthWrite: false,
    });
  } catch {
    if (canvas.parentNode === container) container.removeChild(canvas);
    return () => {};
  }

  const mesh = new Mesh(gl, { geometry: new Triangle(gl), program });

  const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
  let reduceMotion = mediaQuery.matches;
  let raf = 0;
  let pendingRender = 0;
  let time = 0;
  let lastFrame = 0;
  let isVisible = true;
  let isPageVisible = !document.hidden;

  const timeRuns = () => speed > 0 && !paused && !reduceMotion;

  const draw = () => {
    uniforms.uTime.value = time;
    renderer.render({ scene: mesh });
  };

  const frame = (now: number) => {
    raf = 0;
    const delta = lastFrame ? Math.min((now - lastFrame) / 1000, 0.05) : 0;
    lastFrame = now;
    if (timeRuns()) time += delta;
    draw();
    if (isVisible && isPageVisible && timeRuns()) {
      raf = requestAnimationFrame(frame);
    } else {
      lastFrame = 0;
    }
  };

  const syncLoop = () => {
    if (raf !== 0) return;
    if (isVisible && isPageVisible && timeRuns()) {
      lastFrame = 0;
      raf = requestAnimationFrame(frame);
    }
  };

  const requestRender = () => {
    if (raf !== 0 || pendingRender !== 0) return;
    pendingRender = requestAnimationFrame(() => {
      pendingRender = 0;
      if (raf === 0) draw();
      syncLoop();
    });
  };

  const setSize = () => {
    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    renderer.setSize(width, height);
    uniforms.uResolution.value = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    uniforms.uPixelRatio.value = gl.drawingBufferWidth / width;
    draw();
  };

  const resizeObserver = new ResizeObserver(setSize);
  resizeObserver.observe(container);
  setSize();

  const intersectionObserver = new IntersectionObserver(([entry]) => {
    isVisible = entry.isIntersecting;
    if (isVisible) {
      requestRender();
    } else if (raf !== 0) {
      cancelAnimationFrame(raf);
      raf = 0;
      lastFrame = 0;
    }
  });
  intersectionObserver.observe(container);

  const onVisibility = () => {
    isPageVisible = !document.hidden;
    if (isPageVisible) requestRender();
  };
  document.addEventListener("visibilitychange", onVisibility);

  const onMotionChange = () => {
    reduceMotion = mediaQuery.matches;
    if (reduceMotion && raf !== 0) {
      cancelAnimationFrame(raf);
      raf = 0;
      lastFrame = 0;
    }
    requestRender();
  };
  mediaQuery.addEventListener("change", onMotionChange);

  const updateColors = () => {
    uniforms.uColor.value = resolveCssColor(container, color);
    uniforms.uSecondary.value = resolveCssColor(container, secondaryColor);
    uniforms.uSheenColor.value = resolveCssColor(container, sheenColor);
    requestRender();
  };
  const themeObserver = new MutationObserver(updateColors);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });

  requestRender();

  return () => {
    if (raf !== 0) cancelAnimationFrame(raf);
    if (pendingRender !== 0) cancelAnimationFrame(pendingRender);
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    themeObserver.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    mediaQuery.removeEventListener("change", onMotionChange);
    program.remove();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    if (canvas.parentNode === container) container.removeChild(canvas);
    delete container.dataset.silkMounted;
  };
}

const cleanups: Array<() => void> = [];

function initAllSilk(): void {
  const nodes = document.querySelectorAll<HTMLElement>("[data-silk]");
  nodes.forEach((node) => {
    if (node.dataset.silkMounted === "true") return;
    cleanups.push(mountSilkCanvas(node));
  });
}

function destroyAllSilk(): void {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
}

initAllSilk();
document.addEventListener("astro:page-load", initAllSilk);
document.addEventListener("astro:before-swap", destroyAllSilk);

