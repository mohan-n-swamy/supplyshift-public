import type { HubDashboardRow, ShiftData } from './types';
import type { CityMovementRules, MovementRule } from './sheets-client';

// --- Types ---

type SuggestionType = 'recommended' | 'suggested' | 'relay' | 'inactive-own' | 'inactive-nearby' | 'call-city-head';

export interface MovementSuggestion {
  type: SuggestionType;
  targetHub: string;          // hub that NEEDS medics (has slot outs)
  sourceHub: string | null;   // hub to pull medic FROM (null for call-city-head)
  relayHub: string | null;    // intermediate hub for relay movements
  shift: string;              // which shift has slot outs (always 'fasting' — dashboard is fasting-only)
  slotOuts: number;           // how many slot outs at target
  sourceUtilization: number;  // utilization at source hub for this shift
  targetUtilization: number;  // utilization at target hub for this shift
  priority: number;           // P0=0, P1=1, etc. (lower = higher priority)
  hmoName: string | null;
  hmoContact: string | null;
  inactiveStaff?: number;    // for inactive-own/inactive-nearby
  alternates?: MovementSuggestion[];  // fallback options from lower-priority tiers
}

// --- Helpers ---

// Dashboard tracks the Fasting shift only — all suggestions are for fasting.
function getShiftData(hub: HubDashboardRow, _shift: string): ShiftData {
  return hub.fasting;
}

function normalizeHubName(name: string): string {
  return name.toLowerCase().trim();
}

function findHubRow(hubs: HubDashboardRow[], hubName: string): HubDashboardRow | undefined {
  const norm = normalizeHubName(hubName);
  return hubs.find(h => normalizeHubName(h.hubName) === norm);
}

function findMovementRule(rules: MovementRule[], hubName: string): MovementRule | undefined {
  const norm = normalizeHubName(hubName);
  return rules.find(r => normalizeHubName(r.hub) === norm);
}

// --- Core Engine ---

const SHIFTS = ['fasting'] as const;

export function generateMovementSuggestions(
  cityHubs: HubDashboardRow[],
  cityRules: CityMovementRules | undefined,
): MovementSuggestion[] {
  if (!cityRules || cityRules.rules.length === 0) return [];

  const suggestions: MovementSuggestion[] = [];

  for (const shift of SHIFTS) {
    // Find hubs with slot outs OR >=80% utilization for this shift
    const hubsNeedingHelp = cityHubs.filter(h => {
      const sd = getShiftData(h, shift);
      return sd.slotOuts > 0 || (sd.utilization >= 0.8 && sd.slots > 0);
    });

    for (const targetHub of hubsNeedingHelp) {
      const shiftData = getShiftData(targetHub, shift);
      const rule = findMovementRule(cityRules.rules, targetHub.hubName);
      if (!rule) continue;

      const shiftSuggestions = findMovementForHub(
        targetHub, shift, shiftData, rule, cityHubs, cityRules.rules
      );
      suggestions.push(...shiftSuggestions);
    }
  }

  return suggestions;
}

function findMovementForHub(
  targetHub: HubDashboardRow,
  shift: string,
  shiftData: ShiftData,
  rule: MovementRule,
  allHubs: HubDashboardRow[],
  allRules: MovementRule[],
): MovementSuggestion[] {
  // Collect all tiers
  const directSuggestions = findDirectDonors(targetHub, shift, shiftData, rule, allHubs);
  const relaySuggestion = findRelayDonor(targetHub, shift, shiftData, rule, allHubs, allRules);
  const inactiveSuggestions = findInactiveStaff(targetHub, shift, shiftData, rule, allHubs);

  // Build alternates from lower-priority tiers
  const lowerTiers: MovementSuggestion[] = [];
  if (relaySuggestion) lowerTiers.push(relaySuggestion);
  lowerTiers.push(...inactiveSuggestions);

  if (directSuggestions.length > 0) {
    // Attach all lower tiers as alternates on the first direct suggestion
    directSuggestions[0].alternates = lowerTiers.length > 0 ? lowerTiers : undefined;
    return directSuggestions;
  }

  if (relaySuggestion) {
    // Relay is primary; inactive are alternates
    relaySuggestion.alternates = inactiveSuggestions.length > 0 ? inactiveSuggestions : undefined;
    return [relaySuggestion];
  }

  if (inactiveSuggestions.length > 0) {
    return inactiveSuggestions;
  }

  // Rule 7: No movement possible — call City Head
  return [{
    type: 'call-city-head',
    targetHub: targetHub.hubName,
    sourceHub: null,
    relayHub: null,
    shift,
    slotOuts: shiftData.slotOuts,
    sourceUtilization: 0,
    targetUtilization: shiftData.utilization,
    priority: -1,
    hmoName: rule.hmoName,
    hmoContact: rule.hmoContact,
  }];
}

// Rules 1-3: Direct donor check
// Returns ALL qualifying donors: recommended (<60%) first, then suggested (60-80%).
// Sorted: recommended by priority, then suggested by priority.
function findDirectDonors(
  targetHub: HubDashboardRow,
  shift: string,
  shiftData: ShiftData,
  rule: MovementRule,
  allHubs: HubDashboardRow[],
): MovementSuggestion[] {
  const recommended: MovementSuggestion[] = [];
  const suggested: MovementSuggestion[] = [];

  for (let i = 0; i < rule.donors.length; i++) {
    const donorName = rule.donors[i];
    const donorHub = findHubRow(allHubs, donorName);
    if (!donorHub) continue;

    const donorShift = getShiftData(donorHub, shift);

    // >80% → skip entirely
    if (donorShift.utilization > 0.8) continue;

    const entry: MovementSuggestion = {
      type: donorShift.utilization < 0.6 ? 'recommended' : 'suggested',
      targetHub: targetHub.hubName,
      sourceHub: donorName,
      relayHub: null,
      shift,
      slotOuts: shiftData.slotOuts,
      sourceUtilization: donorShift.utilization,
      targetUtilization: shiftData.utilization,
      priority: i,
      hmoName: rule.hmoName,
      hmoContact: rule.hmoContact,
    };

    if (donorShift.utilization < 0.6) {
      recommended.push(entry);
    } else {
      suggested.push(entry);
    }
  }

  // Recommended first, then suggested — both sorted by priority
  return [...recommended, ...suggested];
}

// Rule 4: Relay movements (2-hop pathfinding)
// If target Z has no qualifying direct donors, check:
// For each donor Y of Z (even if Y is >80%):
//   Check Y's donors — if any donor X of Y is <80% util,
//   then X → Y → Z is a relay movement
function findRelayDonor(
  targetHub: HubDashboardRow,
  shift: string,
  shiftData: ShiftData,
  rule: MovementRule,
  allHubs: HubDashboardRow[],
  allRules: MovementRule[],
): MovementSuggestion | null {
  // Best relay: lowest priority sum, then lowest source utilization
  let bestRelay: {
    sourceHub: string;
    relayHub: string;
    sourceUtil: number;
    prioritySum: number;   // sum of priority indices across both hops
    type: SuggestionType;
  } | null = null;

  for (let i = 0; i < rule.donors.length; i++) {
    const relayName = rule.donors[i];
    const relayRule = findMovementRule(allRules, relayName);
    if (!relayRule) continue;

    for (let j = 0; j < relayRule.donors.length; j++) {
      const sourceName = relayRule.donors[j];

      // Don't relay back to the target itself
      if (normalizeHubName(sourceName) === normalizeHubName(targetHub.hubName)) continue;

      const sourceHub = findHubRow(allHubs, sourceName);
      if (!sourceHub) continue;

      const sourceShift = getShiftData(sourceHub, shift);
      if (sourceShift.utilization > 0.8) continue;

      const prioritySum = i + j;
      const type: SuggestionType = 'relay';

      if (!bestRelay || prioritySum < bestRelay.prioritySum ||
          (prioritySum === bestRelay.prioritySum && sourceShift.utilization < bestRelay.sourceUtil)) {
        bestRelay = {
          sourceHub: sourceName,
          relayHub: relayName,
          sourceUtil: sourceShift.utilization,
          prioritySum,
          type,
        };
      }
    }
  }

  if (!bestRelay) return null;

  return {
    type: bestRelay.type,
    targetHub: targetHub.hubName,
    sourceHub: bestRelay.sourceHub,
    relayHub: bestRelay.relayHub,
    shift,
    slotOuts: shiftData.slotOuts,
    sourceUtilization: bestRelay.sourceUtil,
    targetUtilization: shiftData.utilization,
    priority: bestRelay.prioritySum,
    hmoName: rule.hmoName,
    hmoContact: rule.hmoContact,
  };
}

// Rules 5-6: Inactive medics in own hub and nearby hubs
function findInactiveStaff(
  targetHub: HubDashboardRow,
  shift: string,
  shiftData: ShiftData,
  rule: MovementRule,
  allHubs: HubDashboardRow[],
): MovementSuggestion[] {
  const results: MovementSuggestion[] = [];

  // Rule 5/6: Own hub inactive medics (green)
  if (targetHub.inactiveStaff > 0) {
    results.push({
      type: 'inactive-own',
      targetHub: targetHub.hubName,
      sourceHub: targetHub.hubName,
      relayHub: null,
      shift,
      slotOuts: shiftData.slotOuts,
      sourceUtilization: getShiftData(targetHub, shift).utilization,
      targetUtilization: shiftData.utilization,
      priority: -1,
      hmoName: rule.hmoName,
      hmoContact: rule.hmoContact,
      inactiveStaff: targetHub.inactiveStaff,
    });
  }

  // Rule 5/6: Nearby hub inactive medics (yellow) — check donors in priority order
  for (let i = 0; i < rule.donors.length; i++) {
    const donorName = rule.donors[i];
    const donorHub = findHubRow(allHubs, donorName);
    if (!donorHub || donorHub.inactiveStaff === 0) continue;

    results.push({
      type: 'inactive-nearby',
      targetHub: targetHub.hubName,
      sourceHub: donorName,
      relayHub: null,
      shift,
      slotOuts: shiftData.slotOuts,
      sourceUtilization: getShiftData(donorHub, shift).utilization,
      targetUtilization: shiftData.utilization,
      priority: i,
      hmoName: rule.hmoName,
      hmoContact: rule.hmoContact,
      inactiveStaff: donorHub.inactiveStaff,
    });
    break; // Just suggest the highest-priority nearby hub with inactive medics
  }

  return results;
}
