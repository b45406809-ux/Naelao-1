import { PARTNER_SPACE_TEMPLATE } from "./partner.js";
import type { SpaceBlueprint } from "../types.js";
import { FOUNDRY_SPACE_TEMPLATE } from "./foundry-space.js";
import { BUSINESS_BOT_SPACE_TEMPLATES } from "./business-bots.js";
import { PERSONAL_ASSISTANT_SPACE_TEMPLATE, SOFTWARE_DEVELOPMENT_SPACE_TEMPLATE } from "./reference-spaces.js";

/** Templates that ship with Naelao. Hosts offer them only where REFERENCE_TEMPLATES_ENABLED is set. */
export const BUILT_IN_SPACE_TEMPLATES: readonly SpaceBlueprint[] = [
  PERSONAL_ASSISTANT_SPACE_TEMPLATE, SOFTWARE_DEVELOPMENT_SPACE_TEMPLATE, FOUNDRY_SPACE_TEMPLATE as unknown as SpaceBlueprint,
  ...BUSINESS_BOT_SPACE_TEMPLATES, PARTNER_SPACE_TEMPLATE,
];

export * from "./business-bots.js";
export * from "./partner.js";
