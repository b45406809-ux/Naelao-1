"use client";
import * as React from "react";
import { AssistantDeliveryPanel } from "./AssistantDeliveryPanel";
import { Button, FormSelect } from "@naelao/ui";
import { userFacingErrorMessage } from "../lib/user-facing-errors";
import {
  ASSISTANT_CHANNELS,
  resolveAssistantChannels,
  type AssistantChannelPreferences,
  type AssistantEmailProvisioning,
} from "@naelao/agent-sdk";
import {
  getAssistantChannels,
  saveAssistantChannels,
  listProjects,
  type SessionCredentials,
  type AssistantChannelSettings,
  type Project,
} from "@/lib/api";
export function AssistantChannelsPanel({
  spaceId,
  session,
  canManage = false,
  onboarding = false,
}: {
  spaceId: string;
  session: SessionCredentials;
  canManage?: boolean;
  onboarding?: boolean;
}) {
  const [target, setTarget] = React.useState("space"),
    [settings, setSettings] = React.useState<AssistantChannelSettings | null>(
      null
    ),
    [projects, setProjects] = React.useState<Project[]>([]),
    [error, setError] = React.useState(""),
    [busy, setBusy] = React.useState(false);
  const scope = React.useMemo(
    () =>
      target === "project-defaults"
        ? { projectDefaults: true }
        : target.startsWith("project:")
          ? { projectId: target.slice(8) }
          : {},
    [target]
  );
  const template = target === "template-space" || target === "template-project";
  const preferences = settings
    ? template
      ? resolveAssistantChannels(
          target === "template-space" ? "space_assistant" : "project_assistant",
          settings.templateDefaults[
            target === "template-space" ? "spaceAssistant" : "projectAssistants"
          ]
        )
      : settings.preferences
    : null;
  React.useEffect(() => {
    let live = true;
    setSettings(null);
    getAssistantChannels(spaceId, session, scope)
      .then((s) => {
        if (live) setSettings(s);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [spaceId, session, scope]);
  React.useEffect(() => {
    void listProjects(spaceId, session)
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [spaceId, session]);
  async function save(next: AssistantChannelPreferences | undefined) {
    setBusy(true);
    setError("");
    try {
      const preferences = next ?? {};
      setSettings(
        await saveAssistantChannels(
          spaceId,
          session,
          template
            ? {
                templateDefaults: {
                  ...settings?.templateDefaults,
                  [target === "template-space"
                    ? "spaceAssistant"
                    : "projectAssistants"]: preferences,
                },
              }
            : { preferences },
          scope
        )
      );
    } catch (e) {
      setError(userFacingErrorMessage(e, undefined, "Could not save channels"));
    } finally {
      setBusy(false);
    }
  }
  async function saveEmailProvisioning(mode:AssistantEmailProvisioning["defaultMode"]){
    if(!settings)return;
    const config:AssistantEmailProvisioning={provider:"agentmail",defaultMode:mode,provisionOnCreate:template&&mode==="naelao_managed"};
    setBusy(true);setError("");
    try{
      setSettings(await saveAssistantChannels(spaceId,session,template
        ?{templateDefaults:{...settings.templateDefaults,emailProvisioning:{...settings.templateDefaults.emailProvisioning,[target==="template-space"?"spaceAssistant":"projectAssistants"]:config}}}
        :{emailProvisioning:config},scope));
    }catch(e){setError(userFacingErrorMessage(e, undefined, "Could not save email provisioning"));}
    finally{setBusy(false);}
  }
  const emailProvisioning=template
    ? settings?.templateDefaults.emailProvisioning?.[target==="template-space"?"spaceAssistant":"projectAssistants"]??{provider:"agentmail" as const,defaultMode:"none" as const,provisionOnCreate:false}
    : settings?.emailProvisioningOverride??settings?.emailProvisioning??{provider:"agentmail" as const,defaultMode:"none" as const,provisionOnCreate:false};
  return (
    <section className="settings-section">
      <h3>{onboarding ? "Your assistants’ channels" : "Assistant channels"}</h3>
      <p>
        Email is included for Space and Project assistants unless disabled.
        Phone is optional and supports calls and messaging; a number is
        purchased only after you accept its quote.
      </p>
      <FormSelect
        aria-label="Assistant channel scope"
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      >
        <option value="space">My Space assistant</option>
        {canManage && (
          <option value="project-defaults">
            Defaults for Project assistants
          </option>
        )}
        {projects.map((p) => (
          <option key={p.id} value={"project:" + p.id}>
            {p.name} assistant
          </option>
        ))}
        {canManage && (
          <>
            <option value="template-space">
              Exported template: Space assistant defaults
            </option>
            <option value="template-project">
              Exported template: Project assistant defaults
            </option>
          </>
        )}
      </FormSelect>
      {preferences && (
        <>
          <div
            style={{
              display: "flex",
              gap: 12,
              flexWrap: "wrap",
              marginBlock: 12,
            }}
          >
            {ASSISTANT_CHANNELS.filter(
              (ch) => !onboarding || ch === "email" || ch === "phone"
            ).map((channel) => (
              <label key={channel}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={preferences.enabled[channel]}
                  onChange={(e) =>
                    void save({
                      ...preferences,
                      enabled: {
                        ...preferences.enabled,
                        [channel]: e.target.checked,
                      },
                    })
                  }
                />
                {channel === "phone" ? "Phone: calls, SMS and MMS" : channel}
              </label>
            ))}
          </div>
          <label>
            Phone onboarding prompt
            <FormSelect
              aria-label="Phone onboarding prompt"
              disabled={busy}
              value={preferences.phonePrompt}
              onChange={(e) =>
                void save({
                  ...preferences,
                  phonePrompt: e.target
                    .value as AssistantChannelPreferences["phonePrompt"],
                })
              }
            >
              <option value="optional">Optional</option>
              <option value="recommended">Recommended by template</option>
              <option value="required">
                Required for this template’s phone workflows
              </option>
            </FormSelect>
          </label>
          <p>
            Enabling a channel makes it available. Connected accounts and phone
            numbers still need setup. Changing these preferences does not
            release existing numbers.
          </p>
          <label>
            {template?"Template email setup default":"This assistant’s email setup"}
            <FormSelect aria-label="Assistant email provisioning" disabled={busy||(!template&&!canManage)} value={emailProvisioning.defaultMode} onChange={event=>void saveEmailProvisioning(event.target.value as AssistantEmailProvisioning["defaultMode"])}>
              <option value="none">No automatic inbox</option>
              <option value="naelao_managed">Naelao managed · quote required</option>
              <option value="user_connected">Installer connects their AgentMail inbox</option>
            </FormSelect>
          </label>
          <p>{template?"Selecting managed email makes it available for a separate exact quote and owner confirmation after setup; the inbox is not created or charged automatically during install. Installers can also connect their own AgentMail inbox or choose no inbox.":emailProvisioning.defaultMode==="naelao_managed"?"A managed inbox is created only after an owner reviews and confirms its current exact quote. No fixed price is assumed.":"Connect your own AgentMail inbox from the Channels tab; Naelao does not charge an inbox rental."}</p>
          <Button
            disabled={busy}
            variant="secondary"
            onClick={() => void save(undefined)}
          >
            Use inherited defaults
          </Button>
        </>
      )}
      {!template && target !== "project-defaults" && (
        <AssistantDeliveryPanel
          spaceId={spaceId}
          session={session}
          {...(scope.projectId ? { projectId: scope.projectId } : {})}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
