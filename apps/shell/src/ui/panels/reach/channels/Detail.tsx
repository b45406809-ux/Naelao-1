"use client";

import * as React from "react";
import { ALLOWED_MODELS } from "@naelao/billing-core";
import { getAssistantChannels, getAssistantVoice, getChannelMediaCapabilities, listAssistantChannels, listChannelExtensionInstallations, saveAssistantChannels, updateAssistantChannel, type AssistantMailbox, type ChannelLink } from "@/lib/api";
import { modelLabel } from "@/lib/model-label";
import { Failed, Field, Loading, More, Note, Row, Rows, Select, Switch, useLoad } from "../../../kit";
import { useShell } from "../../../shell/ShellData";
import { useCanManage } from "../../machines/shared";
import { Problem, useAct, useCall, type Where } from "../common";
import { channelName, ownLink, type Channel, type Facts } from "./catalogue";
import { ConnectChannel, WebsiteChat } from "./Connect";
import { Email } from "./Email";
import { Phone } from "./Phone";
import type { PhoneState } from "./phone-words";
import { Voice } from "./Voice";
import { TryAsClient, WhatsAppPeople } from "./WhatsAppPeople";

const quiet = <T,>(load: Promise<T>): Promise<T | null> => load.catch(() => null);

/** Everything a channel list needs. A part that can't load leaves only its own channel empty. */
export function useChannels(where: Where) {
  const { spaceId, session, projectId } = where;
  const { botById } = useShell();
  const call = useCall(where);
  const state = useLoad(async () => {
    const [links, settings, mailbox, phone, voice] = await Promise.all([
      listAssistantChannels(spaceId, session, projectId ? { projectId } : undefined),
      quiet(getAssistantChannels(spaceId, session, projectId ? { projectId } : {})), quiet(call<AssistantMailbox>("identity")), quiet(call<PhoneState>("phone-status")), quiet(getAssistantVoice(spaceId, session, projectId)),
    ]);
    return { links, settings, mailbox, phone, voiceOn: voice?.preferences.enabled ?? false };
  }, [spaceId, session, projectId, call]);
  const data = state.data;
  const facts: Facts | null = data && {
    links: data.links, botId: projectId, email: data.mailbox?.identity?.email_address, emailOn: data.settings?.preferences.enabled.email,
    phone: data.phone?.phone && { number: data.phone.phone.phone_number, status: data.phone.phone.status }, voiceOn: data.voiceOn, botName: (id) => botById(id)?.name,
  };
  return { ...state, facts, where };
}
export type Channels = ReturnType<typeof useChannels>;

export function ChannelDetail({ item, state }: { item: Channel; state: Channels }) {
  const { where, data, reload } = state;
  const { bots } = useShell();
  const canManage = useCanManage();
  if (!data) return <Loading rows={3} />;
  const refresh = async () => { await reload(); };
  const missing = <Failed onRetry={() => void reload()}>{item.name} couldn&apos;t be loaded.</Failed>;
  if (item.id === "email") return <><p className="n-grey">There is nothing to connect. Naelao sets email up by itself.</p>{data.mailbox && data.settings ? <Email {...where} mailbox={data.mailbox} settings={data.settings} canManage={canManage} saveSettings={async (body) => { await saveAssistantChannels(where.spaceId, where.session, body, where.projectId ? { projectId: where.projectId } : {}); }} onChange={refresh} /> : missing}</>;
  if (item.id === "phone") return data.phone ? <Phone {...where} state={data.phone} canManage={canManage} onChange={refresh} onTurnOn={async () => {
    const now = await getAssistantChannels(where.spaceId, where.session, where.projectId ? { projectId: where.projectId } : {});
    await saveAssistantChannels(where.spaceId, where.session, { preferences: { ...now.preferences, enabled: { ...now.preferences.enabled, phone: true } } }, where.projectId ? { projectId: where.projectId } : {});
    await reload();
  }} /> : missing;
  if (item.id === "voice") return <Voice {...where} canManage={canManage} onChange={refresh} />;
  if (item.id === "website") return <WebsiteChat {...where} links={data.links} bots={bots.filter((bot) => bot.role !== "space")} canManage={canManage} onChange={refresh} />;
  return <ChatChannel item={item} state={state} links={data.links} canManage={canManage} />;
}

function ChatChannel({ item, state, links, canManage }: { item: Channel; state: Channels; links: ChannelLink[]; canManage: boolean }) {
  const { spaceId, session, projectId } = state.where;
  const { botById, go } = useShell();
  const { busy, error, act } = useAct();
  const refresh = async () => { await state.reload(); };
  const link = ownLink(links, item.id, projectId);
  const addons = useLoad(async () => projectId && link && canManage ? listChannelExtensionInstallations(spaceId, projectId, session) : [], [spaceId, session, projectId, Boolean(link), canManage]);
  const handler = addons.data?.find((one) => one.instance_id === link?.extension_instance_id);
  const others = projectId ? [] : links.filter((one) => one.channel === item.id && one.project_id);
  const change = (body: Omit<Parameters<typeof updateAssistantChannel>[2], "channel">, done: string) => act("change", async () => { await updateAssistantChannel(spaceId, session, { ...body, channel: item.id }); await refresh(); }, done);
  const handlerId = link?.extension_instance_id ?? "";
  const models = ALLOWED_MODELS.filter((model) => !/(^|\/)(cloudflare\/|@cf\/)/.test(model));
  return (
    <div className="n-stack">
      {link && <Rows><Row title="Receive messages" sub={link.enabled ? "On. Turning it off keeps the connection." : "Off. Messages aren't answered."}><Switch on={Boolean(link.enabled)} disabled={!canManage || busy !== null} label={`Receive messages on ${item.name}`} onChange={(on) => void change({ action: on ? "enable" : "disconnect" }, on ? `${item.name} is on` : `${item.name} is off`)} /></Row></Rows>}
      {!link && !canManage && <p className="n-grey">An owner or admin of this Space can connect it.</p>}
      {!link && canManage && <ConnectChannel {...state.where} channel={item} again={false} onChange={refresh} />}
      {link && canManage && projectId && (
        <Field label="Who answers clients" hint={handler?.status === "disabled" ? `${handler.name} is paused, so messages wait for you.` : handlerId ? undefined : "Client messages wait in the inbox for you."}>
          <Select value={handlerId} disabled={busy !== null || addons.loading} onChange={(event) => void change(event.target.value ? { action: "bind_extension", project_id: projectId, extension_instance_id: event.target.value } : { action: "unbind_extension", project_id: projectId }, "Saved")}>
            <option value="">You, from the inbox</option>
            {handlerId && (!handler || handler.status === "disabled") && <option value={handlerId} disabled>{handler ? `${handler.name} (paused)` : "An add-on"}</option>}
            {(addons.data ?? []).filter((one) => one.status === "active" && one.channels.some((part) => part.provider === item.id)).map((one) => <option key={one.instance_id} value={one.instance_id}>{one.name}</option>)}
          </Select>
        </Field>
      )}
      {addons.error && <Failed onRetry={() => void addons.reload()}>{addons.error}</Failed>}
      {handler?.status === "active" && (handler.connections ?? []).filter((one) => one.required && !links.some((other) => other.channel === one.provider && other.enabled)).map((one) => <Note key={one.id} tone="warn">{handler.name} also needs {channelName(one.provider)}: {one.purpose}</Note>)}
      {item.id === "whatsapp" && link && <WhatsAppPeople {...state.where} link={link} handler={handler?.instance_id} canManage={canManage} onChange={refresh} />}
      {item.id === "whatsapp" && link?.enabled && canManage && projectId && handler?.status === "active" && handler.channels.some((part) => part.provider === "whatsapp") && <TryAsClient {...state.where} projectId={projectId} handler={handler.instance_id} />}
      {item.id === "discord" && <DiscordFiles where={state.where} />}
      {link && canManage && (
        <More title="Model and connection">
          <Field label="Model for replies"><Select value={link.model_override ?? ""} disabled={busy !== null} onChange={(event) => void change({ action: "set_model", model_override: event.target.value || null }, "Saved")}>
            <option value="">Same as the rest of the Space</option>{models.map((model) => <option key={model} value={model}>{modelLabel(model)}</option>)}
          </Select></Field>
          <ConnectChannel {...state.where} channel={item} again onChange={refresh} />
        </More>
      )}
      <Problem>{error}</Problem>
      {others.length > 0 && <Rows label="Bots with their own">{others.map((one) => <Row key={one.project_id} title={botById(one.project_id!)?.name ?? "A bot"} sub={one.enabled ? "On" : "Turned off"} onOpen={() => go(`bots/${one.project_id}`)} />)}</Rows>}
    </div>
  );
}

function DiscordFiles({ where }: { where: Where }) {
  const { data } = useLoad(() => getChannelMediaCapabilities(where.spaceId, where.session), [where.spaceId, where.session]);
  const files = data?.channels.discord?.inbound_attachments;
  if (!files) return null;
  const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
  return <p className="n-small n-grey">{files.supported ? `People can add up to ${files.max_files} files to a command, ${mb(files.max_file_bytes)} each and ${mb(files.max_total_bytes)} together. They're kept for up to ${files.retained_up_to_days} days.` : "Files people send aren't read."}{files.ordinary_server_attachments_supported ? "" : " Files in normal server messages aren't read."}</p>;
}
