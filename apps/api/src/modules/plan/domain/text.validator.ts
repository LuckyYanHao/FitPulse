import type { Ruleset } from '../rules/ruleset.types';
import type { GeneratedPlan, PlanExplanation } from './plan.types';

export interface TextViolation {
  path: string;
  category: string;
  message: string;
}

/**
 * 计划文案校验（rules-v1 textValidation）。
 *
 * 覆盖 explanations、动作 notes、session title；免责声明豁免。
 * 禁用词表按规则集逐条匹配，命中即视为安全违规，绝不返回原文。
 */
export function validatePlanText(plan: GeneratedPlan, ruleset: Ruleset): TextViolation[] {
  const violations: TextViolation[] = [];
  const limits = ruleset.textValidation.limits;

  if (plan.disclaimer !== ruleset.textValidation.requiredDisclaimer) {
    violations.push({
      path: 'disclaimer',
      category: 'required_disclaimer',
      message: '免责声明必须与规则集要求完全一致',
    });
  }

  if (plan.explanations.length < limits.minExplanations) {
    violations.push({
      path: 'explanations',
      category: 'count',
      message: `至少需要 ${limits.minExplanations} 条说明`,
    });
  }
  if (plan.explanations.length > limits.maxExplanations) {
    violations.push({
      path: 'explanations',
      category: 'count',
      message: `说明不得超过 ${limits.maxExplanations} 条`,
    });
  }

  const texts: Array<{ path: string; text: string; max?: number }> = [];
  plan.explanations.forEach((explanation, index) => {
    texts.push({ path: `explanations[${index}].text`, text: explanation.text });
  });
  for (const week of plan.weeks) {
    for (const session of week.sessions) {
      texts.push({
        path: `weeks[${week.weekIndex}].sessions[${session.dayOfWeek}].title`,
        text: session.title,
        max: limits.maxTitleChars,
      });
      for (const block of session.blocks) {
        for (const exercise of block.exercises ?? []) {
          if (exercise.notes) {
            texts.push({
              path: `weeks[${week.weekIndex}].sessions[${session.dayOfWeek}].${exercise.exerciseId}.notes`,
              text: exercise.notes,
              max: limits.maxNoteChars,
            });
          }
        }
      }
    }
  }

  for (const item of texts) {
    if (item.max !== undefined && item.text.length > item.max) {
      violations.push({
        path: item.path,
        category: 'length',
        message: `文案超过 ${item.max} 字`,
      });
    }
    for (const category of ruleset.textValidation.forbiddenCategories) {
      for (const pattern of category.patterns) {
        if (matchesPattern(item.text, pattern)) {
          violations.push({
            path: item.path,
            category: category.id,
            message: `命中禁用表述类别 ${category.id}`,
          });
          break;
        }
      }
    }
  }

  const allText = texts.map((item) => item.text).join('\n');
  const hasRiskCode = plan.restrictions.some((restriction) => restriction.code.startsWith('RISK_'));
  if (hasRiskCode && !allText.includes('建议咨询医生')) {
    violations.push({
      path: 'explanations',
      category: 'required_phrase',
      message: '存在风险码时必须包含「建议咨询医生」',
    });
  }
  if (plan.restrictionLevel !== 'none' && !allText.includes('咨询')) {
    violations.push({
      path: 'explanations',
      category: 'required_phrase',
      message: '受限计划必须包含「咨询」提示',
    });
  }

  return violations;
}

/**
 * 说明类违规的修复策略（drop_then_refill）：
 * 删除命中禁用词的说明，并按优先级补足到最少条数；补足文本仍来自规则集模板。
 */
export function sanitizeExplanations(plan: GeneratedPlan, ruleset: Ruleset): PlanExplanation[] {
  const kept = plan.explanations.filter((explanation) =>
    ruleset.textValidation.forbiddenCategories.every((category) =>
      category.patterns.every((pattern) => !matchesPattern(explanation.text, pattern)),
    ),
  );

  if (kept.length >= ruleset.textValidation.limits.minExplanations) {
    return kept.slice(0, ruleset.textValidation.limits.maxExplanations);
  }

  const refill = ruleset.explanations.filter(
    (template) => template.code === 'STANDARD_SAFETY_TEMPLATE' || template.code === 'PROFILE_BASED',
  );
  const result = [...kept];
  for (const template of refill) {
    if (result.length >= ruleset.textValidation.limits.minExplanations) break;
    if (result.some((item) => item.code === template.code)) continue;
    result.push({ code: template.code, text: template.text, source: template.source });
  }
  return result;
}

function matchesPattern(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'u').test(text);
  } catch {
    return false;
  }
}
