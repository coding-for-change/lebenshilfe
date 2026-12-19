# Dependency graph: use cases → feature facades

Use cases (`src/use-cases/`) are the only place where more than one feature facade is
called. Keep this graph updated whenever a use case or feature is added (see `AGENTS.md`).

```mermaid
flowchart LR
  cancelAdminInvitation[cancel-admin-invitation] --> invitations[InvitationFacade]
  createIndirectEventByName[create-indirect-event-by-name] --> vertretungRequests[VertretungRequestsFacade]
  createIndirectEventByName -. via .-> createTimesheetEvent
  createSchoolAssistant[create-school-assistant] --> invitations
  createSchoolAssistant --> schoolAssistants[SchoolAssistantsFacade]
  createSchoolAssistant --> users[UserFacade]
  createTimesheetEvent[create-timesheet-event] --> children[ChildrenFacade]
  createTimesheetEvent --> timesheet[TimesheetFacade]
  deleteSchoolAssistant[delete-school-assistant] --> invitations
  deleteSchoolAssistant --> schoolAssistants
  getAssignedChildren[get-assigned-children] --> children
  getAssignedChildren --> timesheet
  getOnboardingState[get-onboarding-state] --> invitations
  getOnboardingState --> schoolAssistants
  getOnboardingState --> users
  getSchoolAssistantWeek[get-school-assistant-week] --> schoolAssistants
  getSchoolAssistantWeek --> children
  getSchoolAssistantWeek --> timesheet
  inviteAdminUser[invite-admin-user] --> invitations
  inviteAdminUser --> schoolAssistants
  inviteAdminUser --> users
  promoteUserToOwner[promote-user-to-owner] --> users
  removeAdminUser[remove-admin-user] --> users
  resendAdminInvitation[resend-admin-invitation] --> invitations
  resendSchoolAssistantInvitation[resend-school-assistant-invitation] --> invitations
  resendSchoolAssistantInvitation --> schoolAssistants
  resetUserTwoFactor[reset-user-two-factor] --> users
  unlockUserTwoFactor[unlock-user-two-factor] --> users
```
