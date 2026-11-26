export interface BuiltinImagePreset {
  id: string;
  label: string;
  caption: string;
  alt: string;
  src: string;
}

function encodeSvgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const BUILTIN_IMAGE_PRESETS: BuiltinImagePreset[] = [
  {
    id: "macos-glass-waves",
    label: "晨曦流光建筑",
    alt: "晨曦流光玻璃几何艺术插画",
    caption: "macOS 原生毛玻璃光影与流体几何构图",
    src: encodeSvgDataUri(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 640" fill="none">
        <defs>
          <linearGradient id="bg1" x1="0" y1="0" x2="1200" y2="640" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#E0EEFF"/>
            <stop offset="48%" stop-color="#EDE7FF"/>
            <stop offset="100%" stop-color="#FFE6EE"/>
          </linearGradient>
          <linearGradient id="orb1" x1="180" y1="80" x2="720" y2="540" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#0087FF" stop-opacity="0.72"/>
            <stop offset="100%" stop-color="#6366F1" stop-opacity="0.18"/>
          </linearGradient>
          <linearGradient id="orb2" x1="560" y1="140" x2="1060" y2="580" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#F43F5E" stop-opacity="0.52"/>
            <stop offset="100%" stop-color="#F59E0B" stop-opacity="0.18"/>
          </linearGradient>
          <linearGradient id="glass" x1="260" y1="120" x2="940" y2="520" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.38"/>
          </linearGradient>
        </defs>
        <rect width="1200" height="640" rx="28" fill="url(#bg1)"/>
        <circle cx="380" cy="270" r="230" fill="url(#orb1)"/>
        <circle cx="830" cy="360" r="240" fill="url(#orb2)"/>
        <path d="M0 450 C310 350 520 530 830 420 C1000 360 1110 390 1200 355 L1200 640 L0 640 Z" fill="#FFFFFF" fill-opacity="0.45"/>
        <rect x="230" y="132" width="740" height="376" rx="26" fill="url(#glass)" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="2"/>
        <rect x="278" y="182" width="176" height="14" rx="7" fill="#0087FF" fill-opacity="0.48"/>
        <rect x="278" y="218" width="420" height="28" rx="9" fill="#1F2225" fill-opacity="0.78"/>
        <rect x="278" y="266" width="560" height="14" rx="7" fill="#1F2225" fill-opacity="0.28"/>
        <rect x="278" y="294" width="490" height="14" rx="7" fill="#1F2225" fill-opacity="0.20"/>
        <rect x="278" y="348" width="196" height="108" rx="16" fill="#FFFFFF" fill-opacity="0.72" stroke="#0087FF" stroke-opacity="0.22"/>
        <rect x="498" y="348" width="196" height="108" rx="16" fill="#FFFFFF" fill-opacity="0.72" stroke="#8B5CF6" stroke-opacity="0.22"/>
        <rect x="718" y="348" width="196" height="108" rx="16" fill="#FFFFFF" fill-opacity="0.72" stroke="#F43F5E" stroke-opacity="0.22"/>
      </svg>
    `),
  },
  {
    id: "nordic-forest-mist",
    label: "松林静谧山谷",
    alt: "北欧松林与薄雾层峦极简风景插画",
    caption: "适合深度阅读笔记与长文随笔的自然层峦插画",
    src: encodeSvgDataUri(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 640" fill="none">
        <defs>
          <linearGradient id="sky" x1="600" y1="0" x2="600" y2="640" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#DCEBE5"/>
            <stop offset="55%" stop-color="#EEF4EF"/>
            <stop offset="100%" stop-color="#D4E4DC"/>
          </linearGradient>
        </defs>
        <rect width="1200" height="640" rx="28" fill="url(#sky)"/>
        <circle cx="910" cy="158" r="68" fill="#FDE68A" fill-opacity="0.88"/>
        <path d="M0 370 C210 270 390 300 610 355 C820 405 980 280 1200 325 L1200 640 L0 640 Z" fill="#94B8A8" fill-opacity="0.55"/>
        <path d="M0 435 C260 365 510 455 770 385 C955 335 1090 385 1200 410 L1200 640 L0 640 Z" fill="#5B8A76" fill-opacity="0.72"/>
        <path d="M0 510 C320 455 620 535 910 475 C1045 448 1135 470 1200 490 L1200 640 L0 640 Z" fill="#284B3E"/>
      </svg>
    `),
  },
  {
    id: "agent-knowledge-graph",
    label: "本地知识图谱拓扑",
    alt: "双通道本地知识库与 AI Agent 节点网络示意图",
    caption: "SQLite 本地块存储与外部 Agent MCP 协同拓扑图",
    src: encodeSvgDataUri(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 640" fill="none">
        <defs>
          <linearGradient id="darkbg" x1="0" y1="0" x2="1200" y2="640" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#141923"/>
            <stop offset="100%" stop-color="#1E293B"/>
          </linearGradient>
        </defs>
        <rect width="1200" height="640" rx="28" fill="url(#darkbg)"/>
        <g stroke="#38BDF8" stroke-opacity="0.28" stroke-width="2">
          <line x1="280" y1="210" x2="600" y2="320"/>
          <line x1="280" y1="430" x2="600" y2="320"/>
          <line x1="600" y1="320" x2="920" y2="205"/>
          <line x1="600" y1="320" x2="920" y2="435"/>
          <line x1="280" y1="210" x2="280" y2="430"/>
          <line x1="920" y1="205" x2="920" y2="435"/>
        </g>
        <rect x="485" y="252" width="230" height="136" rx="24" fill="#0F172A" stroke="#2EC8FF" stroke-width="2"/>
        <circle cx="600" cy="302" r="18" fill="#2EC8FF" fill-opacity="0.25" stroke="#2EC8FF" stroke-width="2"/>
        <rect x="530" y="338" width="140" height="12" rx="6" fill="#E2E8F0" fill-opacity="0.85"/>
        <rect x="180" y="156" width="200" height="108" rx="20" fill="#1E293B" stroke="#818CF8" stroke-opacity="0.65" stroke-width="1.8"/>
        <rect x="220" y="202" width="120" height="12" rx="6" fill="#C7D2FE"/>
        <rect x="180" y="376" width="200" height="108" rx="20" fill="#1E293B" stroke="#34D399" stroke-opacity="0.65" stroke-width="1.8"/>
        <rect x="220" y="422" width="120" height="12" rx="6" fill="#A7F3D0"/>
        <rect x="820" y="151" width="200" height="108" rx="20" fill="#1E293B" stroke="#FBBF24" stroke-opacity="0.65" stroke-width="1.8"/>
        <rect x="860" y="197" width="120" height="12" rx="6" fill="#FDE68A"/>
        <rect x="820" y="381" width="200" height="108" rx="20" fill="#1E293B" stroke="#FB7185" stroke-opacity="0.65" stroke-width="1.8"/>
        <rect x="860" y="427" width="120" height="12" rx="6" fill="#FECDD3"/>
      </svg>
    `),
  },
];
