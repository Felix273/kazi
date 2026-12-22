import type { DocumentData } from "firebase/firestore";

const amount = (value: unknown) => (typeof value === "number" ? value : 0);

/** What a job's payment is worth, and where that money is now. */
export function jobMoney(job: DocumentData) {
  const isHeld = job.paymentStatus === "escrowed" || job.paymentStatus === "frozen";
  const isReleased = job.paymentStatus === "released";
  return {
    salary: amount(job.salaryKES),
    paid: isHeld || isReleased ? amount(job.employerPaysKES) : 0,
    held: isHeld ? amount(job.employerPaysKES) : 0,
    commission: isReleased ? amount(job.platformFeeKES) : 0,
    workerPay: isReleased ? amount(job.workerEarnsKES) : 0,
  };
}

/** Jobs that are neither finished nor cancelled. */
export function isActiveJob(job: DocumentData) {
  return ["open", "payment_pending", "hired"].includes(job.status || "open");
}
