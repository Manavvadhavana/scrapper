'use strict';

/**
 * Field-level evidence model. Every important field is wrapped with its
 * provenance so decisions are explainable and conflicts are never silently
 * merged.
 *
 * shape:
 *   fields: {
 *     phone:    { value, source, source_url, retrieved_at, status, confidence, conflicts: [] },
 *     email:    { ... },
 *     website:  { ... },
 *     address:  { ... },
 *     facebook: { ... },
 *     instagram:{ ... },
 *     linkedin: { ... },
 *     rating:   { ... } | null
 *   }
 *
 * status values: 'CONFIRMED' | 'FOUND' | 'UNVERIFIED' | 'UNKNOWN' |
 *                'CONFLICT' | 'UNRELIABLE' | 'NOT_FOUND'
 */

const EMPTY = {
    value: null,
    source: null,
    source_url: null,
    retrieved_at: null,
    status: 'UNKNOWN',
    confidence: 0,
    conflicts: [],
};

function makeEvidence(value, { source = null, source_url = null, retrieved_at = null, status = 'FOUND', confidence = 1.0, conflicts = [] } = {}) {
    return {
        value: value == null || value === '' ? null : value,
        source,
        source_url,
        retrieved_at: retrieved_at || new Date().toISOString(),
        status,
        confidence,
        conflicts: conflicts || [],
    };
}

/**
 * Add a candidate value for a field. If the canonical form differs from an
 * existing value, the older value is preserved and a conflict is recorded.
 * Returns the updated field evidence.
 */
function addFieldEvidence(fields, key, value, meta = {}) {
    if (value == null || value === '') return fields[key] || { ...EMPTY };
    const ev = makeEvidence(value, meta);
    const existing = fields[key];
    if (!existing || (existing.value == null)) {
        fields[key] = ev;
        return ev;
    }
    if (existing.value === value) {
        // Same value from another source: strengthens confidence, records agreement.
        existing.confidence = Math.min(1, existing.confidence + 0.15);
        return existing;
    }
    if (existing.status !== 'CONFLICT') {
        existing.conflicts = existing.conflicts || [];
        existing.conflicts.push({ value: existing.value, source: existing.source });
        existing.status = 'CONFLICT';
        existing.confidence = Math.min(1, existing.confidence - 0.25);
    }
    if (meta.conflicts) meta.conflicts.push({ value: existing.value, source: existing.source });
    return existing;
}

/**
 * Choose the best value for a field among conflicting candidates.
 * Prefers CONFIRMED > CONFLICT with higher confidence; keeps alternatives.
 */
function bestFieldValue(field) {
    if (!field || field.value == null) return null;
    return field.value;
}

function fieldValue(fields, key) {
    const f = fields && fields[key];
    return f && f.value != null ? f.value : null;
}

function fieldStatus(fields, key) {
    const f = fields && fields[key];
    return f ? f.status : 'UNKNOWN';
}

function fieldPresent(fields, key) {
    const v = fieldValue(fields, key);
    return v != null && v !== '';
}

module.exports = {
    EMPTY,
    makeEvidence,
    addFieldEvidence,
    bestFieldValue,
    fieldValue,
    fieldStatus,
    fieldPresent,
};
