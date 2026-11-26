import type {
  BlockColorId,
  CardCoverTheme,
  FontFamilyStyle,
  PageBackdropId,
  TextHierarchy,
  ThemeMode,
} from "@/types/block";

export interface PageBackdropPreset {
  id: PageBackdropId;
  label: string;
  swatchLight: string;
  swatchDark: string;
  deskLight: string;
  deskDark: string;
  sheetLight: string;
  sheetDark: string;
  textLight: string;
  textDark: string;
  coverLight: string;
  coverDark: string;
}

export const PAGE_BACKDROP_PRESETS: Record<PageBackdropId, PageBackdropPreset> = {
  default: {
    id: "default",
    label: "纯净默认",
    swatchLight: "#FFFFFF",
    swatchDark: "#252529",
    deskLight: "#F5F6F8",
    deskDark: "#18181B",
    sheetLight: "#FFFFFF",
    sheetDark: "#222225",
    textLight: "#1F2225",
    textDark: "#F4F4F6",
    coverLight: "linear-gradient(125deg, #DCEBFF 0%, #EDE7FF 52%, #FFE9F0 100%)",
    coverDark: "linear-gradient(125deg, #1B314E 0%, #2A2344 55%, #3B2230 100%)",
  },
  morning: {
    id: "morning",
    label: "晨雾微光",
    swatchLight: "#F2E9E4",
    swatchDark: "#38312E",
    deskLight: "linear-gradient(180deg, #E4ECEF 0%, #EFE2DD 100%)",
    deskDark: "linear-gradient(180deg, #1C2023 0%, #241E1D 100%)",
    sheetLight: "#FAF6F4",
    sheetDark: "#272321",
    textLight: "#3F3B33",
    textDark: "#F2ECE8",
    coverLight: "linear-gradient(125deg, #D9E0E3 0%, #EBD7D2 100%)",
    coverDark: "linear-gradient(125deg, #2D373B 0%, #3F312E 100%)",
  },
  paper: {
    id: "paper",
    label: "暖米纸张",
    swatchLight: "#F7F0DB",
    swatchDark: "#373325",
    deskLight: "#EFE8D4",
    deskDark: "#1B1A15",
    sheetLight: "#FBF7EA",
    sheetDark: "#26241C",
    textLight: "#33371B",
    textDark: "#F3EDD9",
    coverLight: "linear-gradient(125deg, #F5DFB8 0%, #E7E0B2 100%)",
    coverDark: "linear-gradient(125deg, #403824 0%, #303421 100%)",
  },
  sage: {
    id: "sage",
    label: "松针青灰",
    swatchLight: "#E5ECE2",
    swatchDark: "#263329",
    deskLight: "#DFE6DC",
    deskDark: "#161B17",
    sheetLight: "#F4F7F2",
    sheetDark: "#1F2621",
    textLight: "#242D24",
    textDark: "#E8F0E9",
    coverLight: "linear-gradient(125deg, #CDE0CF 0%, #D7E5E8 100%)",
    coverDark: "linear-gradient(125deg, #243828 0%, #1F3035 100%)",
  },
  rose: {
    id: "rose",
    label: "陶土暖粉",
    swatchLight: "#EEDCD7",
    swatchDark: "#3B2829",
    deskLight: "#EAE0DC",
    deskDark: "#1D1718",
    sheetLight: "#FAF3F1",
    sheetDark: "#282021",
    textLight: "#492721",
    textDark: "#F4E8E6",
    coverLight: "linear-gradient(125deg, #F2D4CC 0%, #E6DAE8 100%)",
    coverDark: "linear-gradient(125deg, #432829 0%, #312437 100%)",
  },
  slate: {
    id: "slate",
    label: "极地冰蓝",
    swatchLight: "#DDE7F3",
    swatchDark: "#243042",
    deskLight: "#E3EBF3",
    deskDark: "#141820",
    sheetLight: "#F6FAFD",
    sheetDark: "#1C222C",
    textLight: "#1C2938",
    textDark: "#EAF1FA",
    coverLight: "linear-gradient(125deg, #CBE0F8 0%, #DDE3F6 100%)",
    coverDark: "linear-gradient(125deg, #20334A 0%, #242942 100%)",
  },
};

export const FONT_FAMILY_OPTIONS: Array<{
  id: FontFamilyStyle;
  label: string;
  sublabel: string;
  cssClass: string;
}> = [
  { id: "sans", label: "Sans", sublabel: "现代系统", cssClass: "font-craft-sans" },
  { id: "serif", label: "Serif", sublabel: "人文衬线", cssClass: "font-craft-serif" },
  { id: "mono", label: "Mono", sublabel: "等宽极客", cssClass: "font-craft-mono" },
];

export const TEXT_HIERARCHY_OPTIONS: Array<{
  id: TextHierarchy;
  label: string;
  shortLabel: string;
  className: string;
}> = [
  { id: "title", label: "Title", shortLabel: "T1", className: "text-[24px] font-bold leading-[1.18] tracking-[-0.02em]" },
  { id: "subtitle", label: "Subtitle", shortLabel: "T2", className: "text-[20px] font-semibold leading-[1.24] tracking-[-0.015em]" },
  { id: "heading", label: "Heading", shortLabel: "H3", className: "text-[17px] font-semibold leading-[1.3] tracking-[-0.01em]" },
  { id: "strong", label: "Strong", shortLabel: "B", className: "text-[15.5px] font-semibold leading-[1.48]" },
  { id: "body", label: "Body", shortLabel: "Aa", className: "text-[15px] font-normal leading-[1.65]" },
  { id: "caption", label: "Caption", shortLabel: " sm", className: "text-[13px] font-normal leading-[1.5] opacity-70" },
];

export interface BlockColorToken {
  id: BlockColorId;
  label: string;
  dot: string;
  textLight: string;
  textDark: string;
  bgLight: string;
  bgDark: string;
  stripe: string;
}

export const BLOCK_COLOR_TOKENS: Record<BlockColorId, BlockColorToken> = {
  default: {
    id: "default",
    label: "默认",
    dot: "#8E8E93",
    textLight: "inherit",
    textDark: "inherit",
    bgLight: "rgba(0, 0, 0, 0.035)",
    bgDark: "rgba(255, 255, 255, 0.055)",
    stripe: "rgba(128, 128, 136, 0.45)",
  },
  gray: {
    id: "gray",
    label: "石板灰",
    dot: "#64748B",
    textLight: "#475569",
    textDark: "#CBD5E1",
    bgLight: "rgba(100, 116, 139, 0.09)",
    bgDark: "rgba(148, 163, 184, 0.12)",
    stripe: "#64748B",
  },
  blue: {
    id: "blue",
    label: "海洋蓝",
    dot: "#0087FF",
    textLight: "#0062BD",
    textDark: "#66C2FF",
    bgLight: "rgba(0, 135, 255, 0.085)",
    bgDark: "rgba(46, 200, 255, 0.12)",
    stripe: "#0087FF",
  },
  emerald: {
    id: "emerald",
    label: "翡翠绿",
    dot: "#10B981",
    textLight: "#047857",
    textDark: "#6EE7B7",
    bgLight: "rgba(16, 185, 129, 0.09)",
    bgDark: "rgba(52, 211, 153, 0.12)",
    stripe: "#10B981",
  },
  amber: {
    id: "amber",
    label: "琥珀金",
    dot: "#F59E0B",
    textLight: "#B45309",
    textDark: "#FCD34D",
    bgLight: "rgba(245, 158, 11, 0.10)",
    bgDark: "rgba(251, 191, 36, 0.12)",
    stripe: "#F59E0B",
  },
  rose: {
    id: "rose",
    label: "珊瑚红",
    dot: "#F43F5E",
    textLight: "#BE123C",
    textDark: "#FDA4AF",
    bgLight: "rgba(244, 63, 94, 0.085)",
    bgDark: "rgba(251, 113, 133, 0.12)",
    stripe: "#F43F5E",
  },
  violet: {
    id: "violet",
    label: "鸢尾紫",
    dot: "#8B5CF6",
    textLight: "#6D28D9",
    textDark: "#C4B5FD",
    bgLight: "rgba(139, 92, 246, 0.09)",
    bgDark: "rgba(167, 139, 250, 0.13)",
    stripe: "#8B5CF6",
  },
};

export function resolveBackdropStyle(backdropId: PageBackdropId, theme: ThemeMode) {
  const preset = PAGE_BACKDROP_PRESETS[backdropId];
  return {
    desk: theme === "dark" ? preset.deskDark : preset.deskLight,
    sheet: theme === "dark" ? preset.sheetDark : preset.sheetLight,
    text: theme === "dark" ? preset.textDark : preset.textLight,
    cover: theme === "dark" ? preset.coverDark : preset.coverLight,
  };
}

export interface CardCoverThemePreset {
  id: CardCoverTheme;
  label: string;
  swatch: string;
  mappedBackdrop: PageBackdropId;
  mappedColor: BlockColorId;
  hasCoverBand: boolean;
  surfaceLight: string;
  surfaceDark: string;
  coverGradientLight: string;
  coverGradientDark: string;
  accentDot: string;
}

export const CARD_COVER_THEMES: Record<CardCoverTheme, CardCoverThemePreset> = {
  subtle: {
    id: "subtle",
    label: "纯净白卡",
    swatch: "#F4F5F7",
    mappedBackdrop: "default",
    mappedColor: "default",
    hasCoverBand: false,
    surfaceLight: "#FFFFFF",
    surfaceDark: "#27272C",
    coverGradientLight: "linear-gradient(125deg, #E8EEF5 0%, #F3F4F8 100%)",
    coverGradientDark: "linear-gradient(125deg, #2D3039 0%, #25262B 100%)",
    accentDot: "#64748B",
  },
  sunset: {
    id: "sunset",
    label: "暖金琥珀",
    swatch: "#F59E0B",
    mappedBackdrop: "paper",
    mappedColor: "amber",
    hasCoverBand: true,
    surfaceLight: "#FFFDF7",
    surfaceDark: "#29251D",
    coverGradientLight: "linear-gradient(120deg, #FDE68A 0%, #FED7AA 55%, #FECDD3 100%)",
    coverGradientDark: "linear-gradient(120deg, #523C18 0%, #4A2D1F 55%, #44232C 100%)",
    accentDot: "#F59E0B",
  },
  ocean: {
    id: "ocean",
    label: "晴空极光",
    swatch: "#0087FF",
    mappedBackdrop: "slate",
    mappedColor: "blue",
    hasCoverBand: true,
    surfaceLight: "#F8FBFF",
    surfaceDark: "#1E2530",
    coverGradientLight: "linear-gradient(120deg, #BAE6FD 0%, #C7D2FE 55%, #E0E7FF 100%)",
    coverGradientDark: "linear-gradient(120deg, #173753 0%, #242B4D 60%, #1F293D 100%)",
    accentDot: "#0087FF",
  },
  forest: {
    id: "forest",
    label: "松林青苔",
    swatch: "#10B981",
    mappedBackdrop: "sage",
    mappedColor: "emerald",
    hasCoverBand: true,
    surfaceLight: "#F7FBF8",
    surfaceDark: "#1E2722",
    coverGradientLight: "linear-gradient(120deg, #A7F3D0 0%, #CCFBF1 55%, #D9F99D 100%)",
    coverGradientDark: "linear-gradient(120deg, #163B2E 0%, #16373B 60%, #253822 100%)",
    accentDot: "#10B981",
  },
  lavender: {
    id: "lavender",
    label: "暮光鸢尾",
    swatch: "#8B5CF6",
    mappedBackdrop: "default",
    mappedColor: "violet",
    hasCoverBand: true,
    surfaceLight: "#FAF8FF",
    surfaceDark: "#262131",
    coverGradientLight: "linear-gradient(120deg, #DDD6FE 0%, #F5D0FE 60%, #FCE7F3 100%)",
    coverGradientDark: "linear-gradient(120deg, #352554 0%, #43234B 60%, #3A2235 100%)",
    accentDot: "#8B5CF6",
  },
  rose: {
    id: "rose",
    label: "陶土晨曦",
    swatch: "#F43F5E",
    mappedBackdrop: "rose",
    mappedColor: "rose",
    hasCoverBand: true,
    surfaceLight: "#FFF9F8",
    surfaceDark: "#2B2123",
    coverGradientLight: "linear-gradient(120deg, #FECDD3 0%, #FED7AA 65%, #FDE68A 100%)",
    coverGradientDark: "linear-gradient(120deg, #4B222B 0%, #462B22 65%, #3E331F 100%)",
    accentDot: "#F43F5E",
  },
  midnight: {
    id: "midnight",
    label: "深空星云",
    swatch: "#334155",
    mappedBackdrop: "morning",
    mappedColor: "gray",
    hasCoverBand: true,
    surfaceLight: "#F8FAFC",
    surfaceDark: "#20232A",
    coverGradientLight: "linear-gradient(120deg, #CBD5E1 0%, #E2E8F0 55%, #DDD6FE 100%)",
    coverGradientDark: "linear-gradient(120deg, #1E293B 0%, #0F172A 55%, #2E1065 100%)",
    accentDot: "#64748B",
  },
};
