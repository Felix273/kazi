'use strict';

// Keep in sync with AppConstants (Dart) and the fee checks in firestore.rules.
const EMPLOYER_FEE_PERCENT = 0.1;
const WORKER_FEE_PERCENT = 0.05;
const PLATFORM_FEE_PERCENT = 0.15;

function round2(value) {
  return Math.round(value * 100) / 100;
}

function computeFees(salaryKES) {
  const salary = Number(salaryKES);
  return {
    employerPaysKES: round2(salary * (1 + EMPLOYER_FEE_PERCENT)),
    workerEarnsKES: round2(salary * (1 - WORKER_FEE_PERCENT)),
    platformFeeKES: round2(salary * PLATFORM_FEE_PERCENT),
  };
}

module.exports = {
  EMPLOYER_FEE_PERCENT,
  WORKER_FEE_PERCENT,
  PLATFORM_FEE_PERCENT,
  computeFees,
};
