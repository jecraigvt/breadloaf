import type { FamilyRosterCandidate } from "./family-member-matcher";

interface RosterSeedPerson extends FamilyRosterCandidate {
  maidenName?: string;
  branch?: string;
  isBranchRoot?: boolean;
  sortOrder?: number;
  isMinor?: boolean;
  canClaim?: boolean;
  deceased?: boolean;
  isFounder?: boolean;
  isCurator?: boolean;
  needsReview?: string;
}

/** Roster maintenance cannot replace access decisions on an existing profile. */
export function familyRosterSeedData(person: RosterSeedPerson, existing: boolean) {
  return {
    name: person.name, displayName: person.displayName,
    surname: person.surname ?? null, maidenName: person.maidenName ?? null,
    branch: person.isBranchRoot ? person.branch ?? null : undefined,
    isBranchRoot: Boolean(person.isBranchRoot), sortOrder: person.sortOrder ?? 0,
    isFounder: Boolean(person.isFounder), needsReview: person.needsReview ?? null,
    ...(existing ? {} : { isMinor: Boolean(person.isMinor), canClaim: person.canClaim ?? true,
      deceased: Boolean(person.deceased), isCurator: Boolean(person.isCurator) }),
  };
}
