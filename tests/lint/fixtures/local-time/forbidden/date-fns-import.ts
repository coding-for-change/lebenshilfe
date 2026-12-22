// lint-as: src/features/holiday-plans/components/some-picker.tsx
// errors: 2
// date-fns computes in the device's time zone.
import { format } from "date-fns";
import { de } from "date-fns/locale";

export const label = format(new Date(), "dd.MM.yyyy", { locale: de });
