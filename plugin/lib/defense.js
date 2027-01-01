// 与根包 CommonJS 入口共用同一组规则，保留插件原有 ESM 接口。
import defense from './defense.cjs';
export const {
  UPSTREAM_PATTERN_COUNT, SECRET_PATTERNS, fingerprint, isLuhnCard, redactSecrets,
  detectPromptInjection, DefenseError, applyDefense, parseDefensePolicy, screenWithPolicy,
} = defense;
