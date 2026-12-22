import "server-only";

import {
  getLatestConsent,
  listConsentEventsForUser,
  recordConsentEvent,
} from "./services";
import { ConsentType } from "./schemas";

export const ConsentFacade = {
  async recordMapsConsent(userId: string, granted: boolean) {
    return recordConsentEvent(userId, ConsentType.GOOGLE_MAPS, granted);
  },

  async getMapsConsent(userId: string) {
    return getLatestConsent(userId, ConsentType.GOOGLE_MAPS);
  },

  /** The full consent history of a user, for a data-subject export. */
  async listEventsForDataExport(userId: string) {
    return listConsentEventsForUser(userId);
  },
};
