// frontend/src/PromptBar.d.ts
import type React from "react";

export interface PromptBarSource {
  key: string;
  name: string;
  description?: string;
  icon?: React.ReactNode | unknown;
  attach?: boolean;
}

export interface PromptBarCommand {
  key: string;
  name: string;
  description?: string;
}

export interface PromptBarModel {
  key: string;
  name: string;
  tag?: string;
}

export interface PromptBarMeta {
  model?: PromptBarModel;
  effort?: string;
  attachments?: unknown[];
}

export interface PromptBarProps {
  placeholder?: string;
  sources?: PromptBarSource[];
  commands?: PromptBarCommand[];
  models?: PromptBarModel[];
  defaultModel?: string;
  efforts?: string[];
  defaultEffort?: string;
  onEffortChange?: (effort: string) => void;
  busy?: boolean;
  onSend?: (text: string, meta?: PromptBarMeta) => void | Promise<void>;
  onStop?: () => void;
  onAttach?: () => void;
  onDictate?: () => Promise<string> | string;
  background?: string;
  color?: string;
  menuBackground?: string;
  sparkColor?: string;
  sparkBoost?: number;
  width?: number | string;
  radius?: number;
  maxRows?: number;
  morphDuration?: number;
  squash?: number;
  tilt?: number;
  pressScale?: number;
  className?: string;
  externalDraft?: { text: string; seq: number } | null;
}

declare const PromptBar: React.FC<PromptBarProps>;
export default PromptBar;
