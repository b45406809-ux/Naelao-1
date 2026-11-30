// Compile-time contract (run: pnpm exec tsc -p tests/contract/tsconfig.json). Not a vitest file.
// Both hand-written ProvisionMessage declarations must be assignable to AND from the shared schema type, so that
// replacing them with `@naelao/types/contracts` `ProvisionMessage` is a pure type-import change.
import type { ProvisionMessage as ProvisionContract } from "@naelao/types/contracts";
import type { ProvisionMessage as SpacesDeclaration } from "../../../workers/spaces/src/create-space";
import type { ProvisionMessage as ProvisionerDeclaration } from "../../../workers/provisioner/src/message-contract";

type Assert<T extends true> = T;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type SpacesAssignableToContract = Assert<[SpacesDeclaration] extends [ProvisionContract] ? true : false>;
export type ProvisionerAssignableToContract = Assert<[ProvisionerDeclaration] extends [ProvisionContract] ? true : false>;
export type ContractAssignableToSpaces = Assert<[ProvisionContract] extends [SpacesDeclaration] ? true : false>;
export type ContractAssignableToProvisioner = Assert<[ProvisionContract] extends [ProvisionerDeclaration] ? true : false>;
export type DeclarationsAreMutuallyAssignable = Assert<Mutual<SpacesDeclaration, ProvisionerDeclaration>>;
