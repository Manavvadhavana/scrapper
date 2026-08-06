/**
 * Obscura Lead Pipeline Regression & Quality Test Suite
 * ----------------------------------------------------
 * Verifies strict zero-synthetic extraction, canonical duplicate detection,
 * platform URL rejection, guessed email prevention, and dataset anomaly detection.
 */

const fs = require('fs');
const path = require('path');
const { validateBusinessName, validateAddress, validatePhone, validateWebsite, validateEmail, evaluateLeadQuality, detectDatasetAnomalies } = require('./validator');
const { getCanonicalName, deduplicateLeads } = require('./deduper');

let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, failureMsg = '') {
    if (condition) {
        console.log(`  ✅ [PASS] ${testName}`);
        passedTests++;
    } else {
        console.error(`  ❌ [FAIL] ${testName} - ${failureMsg}`);
        failedTests++;
    }
}

console.log("=========================================================");
console.log("    OBSCURA LEAD PIPELINE REGRESSION & AUDIT TEST SUITE   ");
console.log("=========================================================\n");

// Test 1: Faulty 500-Row Synthetic Dataset Rejection
console.log("Test 1: Faulty Synthetic Dataset Rejection");
const faultyDataset = [];
for (let i = 0; i < 50; i++) {
    faultyDataset.push({
        business_name: `Apex Dental Clinic Care of Austin${i > 0 ? ` (${i+1})` : ''}`,
        category: "Dental Clinics",
        location: "Austin, TX",
        address: `${100 + i * 18} Main St, Austin, TX`, // arithmetic address
        phone: i % 2 === 0 ? "469996.5377" : "0123456789", // decimal and fake phone
        website_url: "https://fonts.gstatic.com", // infrastructure domain
        has_website: true,
        email: "contact@fonts.gstatic.com", // guessed platform email
        google_maps_rating: (4.1 + (i % 9) * 0.1).toFixed(1), // cycling rating
        reviews_count: 18 + i * 14 // fixed review increment
    });
}

const anomalyCheck = detectDatasetAnomalies(faultyDataset);
assert(anomalyCheck.suspicious === true, "Dataset anomaly detector flags faulty synthetic dataset", `Detected: ${anomalyCheck.anomalies.join(', ')}`);

let rejectedCount = 0;
faultyDataset.forEach(lead => {
    const qual = evaluateLeadQuality(lead);
    if (qual.verification_status === 'REJECTED') rejectedCount++;
});
assert(rejectedCount === faultyDataset.length, "All synthetic records are rejected by validation pipeline", `Rejected ${rejectedCount}/${faultyDataset.length}`);

// Test 2: Canonical Name & Duplicate Detection
console.log("\nTest 2: Canonical Duplicate Detection");
const name1 = "Austin Dental Care Group, Inc. (2)";
const name2 = "austin dental care group llc";
assert(getCanonicalName(name1) === getCanonicalName(name2), "Canonical name normalization matches despite suffixes '(2)', 'Inc.', 'LLC', and casing");

const dupLeads = [
    { business_name: "Apex Plumbing LLC", phone: "(512) 555-9876", website_url: "https://apexplumbing.com", location: "Austin, TX", google_maps_url: "maps_1" },
    { business_name: "Apex Plumbing (2)", phone: "(512) 555-9876", website_url: "https://apexplumbing.com", location: "Austin, TX", google_maps_url: "maps_1" }
];
const dedupRes = deduplicateLeads(dupLeads);
assert(dedupRes.uniqueLeads.length === 1, "Duplicate detector merges '(2)' suffix copy into single primary lead");

// Test 3: Infrastructure Domain Rejection
console.log("\nTest 3: Infrastructure Domain Rejection");
assert(validateWebsite("https://fonts.gstatic.com").valid === false, "fonts.gstatic.com is rejected as a website");
assert(validateWebsite("https://www.google.com/maps/place/xyz").valid === false, "google.com/maps URL is rejected as a business website");
assert(validateWebsite("https://streetviewpixels-pa.clients.google.com").valid === false, "Google streetview infrastructure is rejected as a website");
assert(validateWebsite("https://austindentist.com").valid === true, "Real business domain (austindentist.com) is accepted");

// Test 4: Guessed Email Prevention
console.log("\nTest 4: Guessed Email Prevention");
assert(validateEmail("contact@austindentist.com", "GUESSED").valid === false, "Guessed email (discoveryType='GUESSED') is strictly rejected");
assert(validateEmail("info@austindentist.com", "DIRECT_LISTING").valid === true, "Directly published email (discoveryType='DIRECT_LISTING') is accepted");

// Test 5: Phone Number Validation & Decimal Rejection
console.log("\nTest 5: Phone Validation & Decimal Rejection");
assert(validatePhone("469996.5377").valid === false, "Decimal formatted phone number (469996.5377) is rejected");
assert(validatePhone("0123456789").valid === false, "Fake sequential phone number (0123456789) is rejected");
assert(validatePhone("(512) 892-3400").valid === false, "US phone number (512) 892-3400 correctly rejected by AU validator");
assert(validatePhone("(02) 9221 1530").valid === true, "Valid Australian landline (02) 9221 1530 is accepted");
assert(validatePhone("0412 345 678").valid === true, "Valid Australian mobile 0412 345 678 is accepted");

// Test Summary
console.log("\n=========================================================");
console.log(`    TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED`);
console.log("=========================================================");

if (failedTests > 0) {
    process.exit(1);
}
