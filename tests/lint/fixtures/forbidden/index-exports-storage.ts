// lint-as: src/features/timesheet/index.ts
// expect: boundaries/dependencies
// message: A feature index.ts is also loaded in the browser
// Object storage holds the S3 credentials.
export { uploadSignaturePng } from "@/lib/storage";
