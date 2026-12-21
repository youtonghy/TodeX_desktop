import { useState } from 'react';
import { IconComputerLine, IconDeleteBinLine, IconGroupLine, IconServerLine, IconSettings3Line } from '@/components/foundations/icons/icons';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { RadioGroup } from '@/components/base/radio/radio';
import { RadioCard } from '@/components/base/radio/radio-card';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Select, SelectItem } from '@/components/base/select/select';
import { Switch } from '@/components/base/switch/switch';
import { Textarea } from '@/components/base/textarea/textarea';
import { isShareableMeshAddress, isMeshJoinCode, type MeshRelayRole } from '@todex/protocol/mesh';
import { connectionStateLabel } from '../../session/helpers';
import type { MeshGroupView, MeshJoinView, MeshMemberView } from '../../session/useMeshGroups';
import type { MeshSettingsSession } from '../../session/sessionTypes';
import { getLocale, useT } from '../../i18n';
import { Alert } from '../ui/alert';
import { CodeBlock } from '../ui/code-block';
import { EmptyState } from '../ui/empty-state';
import { IconAction } from '../ui/icon-action';
import { ConfirmDialog, Modal } from '../ui/modal';
import { QrCode } from '../ui/qr-code';
import { Spinner } from '../ui/spinner';
import { LostWorkspacesNote } from './LostWorkspacesNote';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow } from './SettingsRows';

// Settings → Backend groups (TodeX_backend docs/mesh-v1.md): create or join a
// group, approve devices that ask to join (approval also covers history),
// invite devices, add backends and remove members. Point-to-point backends
// stay under Backend connections.

const STATE_COLORS = { open: 'lime', connecting: 'yellow', error: 'rose', closed: 'neutral', idle: 'neutral' } as const;

type Dialog =
  | { kind: 'create' }
  | { kind: 'recovery'; words: string[] }
  | { kind: 'join' }
  | { kind: 'invite'; group: MeshGroupView }
  | { kind: 'addBackend'; group: MeshGroupView }
  | { kind: 'approve'; request: MeshJoinView }
  | { kind: 'remove'; group: MeshGroupView; member: MeshMemberView }
  | { kind: 'node'; group: MeshGroupView; member: MeshMemberView }
  | { kind: 'leave'; group: MeshGroupView }
  | { kind: 'forgetLeaving'; group: MeshGroupView };

export function MeshGroupSettings({ session }: { session: MeshSettingsSession }) {
  const t = useT();
  const mesh = session.meshGroups;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { setDialog(null); setError(''); setBusy(false); };
  // The backend profiles a remove, leave or forget dialog takes away: the
  // removed node's, or every one of the group when this device goes.
  const removedProfileIds = (() => {
    if (dialog?.kind !== 'remove' && dialog?.kind !== 'leave' && dialog?.kind !== 'forgetLeaving') return [];
    const groupId = dialog.group.groupId;
    const nodeId = dialog.kind === 'remove' && dialog.member.id !== dialog.group.deviceId ? dialog.member.id : null;
    return session.backendConnections
      .filter((profile) => profile.mesh?.groupId === groupId && (nodeId === null || profile.mesh.nodeId === nodeId))
      .map((profile) => profile.id);
  })();
  const lostWorkspaces = removedProfileIds.length ? session.workspacesLostWithBackends(removedProfileIds) : [];
  /** Runs a dialog's action: errors stay in the dialog. */
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('mesh.actionFailed'));
      setBusy(false);
    }
  };

  const actions = (
    <>
      <Button size="small" variant="secondary" onClick={() => setDialog({ kind: 'join' })}>{t('mesh.join')}</Button>
      <Button size="small" variant="secondary" onClick={() => setDialog({ kind: 'create' })}>{t('mesh.create')}</Button>
    </>
  );

  return (
    <>
      {mesh.joinRequests.length ? (
        <SettingsGroup label={t('mesh.pendingTitle')} description={t('mesh.pendingHint')}>
          <SettingsCard>
            {mesh.joinRequests.map((request) => (
              <SettingsRow
                key={request.requestId}
                icon={IconComputerLine}
                label={request.deviceName}
                description={t('mesh.pendingDetail', { group: request.groupName, peer: request.peerAddress || '—' })}
              >
                <span className="font-mono text-body-2-medium text-text-primary">{request.verificationCode}</span>
                <Button size="small" variant="secondary" onClick={() => void mesh.rejectJoin(request).catch(() => undefined)}>{t('mesh.reject')}</Button>
                <Button size="small" onClick={() => setDialog({ kind: 'approve', request })}>{t('mesh.approve')}</Button>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsGroup>
      ) : null}

      {mesh.joinProgress.status !== 'idle' ? <JoinProgress session={session} /> : null}

      {mesh.groups.length === 0 ? (
        <SettingsCard>
          <EmptyState icon={IconGroupLine} title={t('mesh.emptyTitle')} description={t('mesh.emptyHint')}>
            {actions}
          </EmptyState>
        </SettingsCard>
      ) : mesh.groups.map((group, index) => group.leaving ? (
        // Leaving: only the nodes still to confirm the final roster, and the
        // ways to finish.
        <SettingsGroup key={group.groupId} label={group.name} description={t('mesh.leavingHint')} action={index === 0 ? actions : undefined}>
          <SettingsCard>
            {group.leaving.pendingNodes.map((node) => (
              <SettingsRow key={node.id} icon={IconServerLine} label={node.name} description={t('mesh.leavingNode')}>
                <Chip variant="caption" color={STATE_COLORS[node.state]}>{connectionStateLabel(node.state)}</Chip>
              </SettingsRow>
            ))}
            <SettingsRow label={t('mesh.leavingActions')} description={t('mesh.leavingActionsHint')}>
              <Button size="small" variant="secondary" onClick={() => void mesh.retryLeave(group.groupId).catch(() => undefined)}>{t('mesh.retry')}</Button>
              <Button size="small" variant="secondary" onClick={() => setDialog({ kind: 'forgetLeaving', group })}>{t('mesh.forgetLeaving')}</Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
      ) : (
        <SettingsGroup
          key={group.groupId}
          label={group.name}
          description={group.pending ? t('mesh.pendingRoster') : t('mesh.groupHint', { version: group.version })}
          action={(
            <>
              {index === 0 ? actions : null}
              <Button size="small" variant="secondary" disabled={group.pending || !group.invite} onClick={() => setDialog({ kind: 'invite', group })}>{t('mesh.invite')}</Button>
              <Button size="small" variant="secondary" disabled={group.pending} onClick={() => setDialog({ kind: 'addBackend', group })}>{t('mesh.addBackend')}</Button>
            </>
          )}
        >
          <SettingsCard>
            {group.members.map((member) => (
              <SettingsRow
                key={member.id}
                icon={member.kind === 'node' ? IconServerLine : IconComputerLine}
                label={(
                  <span className="flex items-center gap-2">
                    <span className="truncate">{member.name}</span>
                    {member.self ? <Chip variant="caption" color="neutral">{t('mesh.thisDevice')}</Chip> : null}
                    {member.local ? <Chip variant="caption" color="cyan">{t('mesh.localNode')}</Chip> : null}
                    {member.hub ? <Chip variant="caption" color="purple">{t('mesh.hub')}</Chip> : null}
                  </span>
                )}
                description={member.kind === 'node'
                  ? (member.info?.urls[0] ?? member.id)
                  : member.id}
              >
                {member.kind === 'node' ? (
                  <>
                    {member.via ? <Chip variant="caption" color="blue">{t('mesh.viaRelay', { name: member.via })}</Chip> : null}
                    <Chip variant="caption" color={STATE_COLORS[member.state ?? 'idle']}>{member.profileId ? connectionStateLabel(member.state ?? 'idle') : member.local ? t('mesh.localNoAddress') : t('mesh.nodeUnknown')}</Chip>
                    {member.profileId && (member.state === 'error' || member.state === 'closed') ? (
                      <Button size="small" variant="secondary" onClick={() => mesh.retryNode(member.profileId!)}>{t('mesh.retry')}</Button>
                    ) : null}
                    <IconAction icon={IconSettings3Line} size="sm" aria-label={t('mesh.nodeSettings', { name: member.name })} onClick={() => setDialog({ kind: 'node', group, member })} />
                  </>
                ) : (
                  <Chip variant="caption" color={member.online ? 'lime' : 'neutral'}>
                    {member.online ? t('mesh.online') : member.lastSeen ? t('mesh.lastSeen', { when: relativeTime(member.lastSeen) }) : t('mesh.offline')}
                  </Chip>
                )}
                {member.self ? null : (
                  <IconAction icon={IconDeleteBinLine} size="sm" aria-label={t('mesh.removeMember', { name: member.name })} onClick={() => setDialog({ kind: 'remove', group, member })} />
                )}
              </SettingsRow>
            ))}
            {group.pending ? <SettingsNote>{t('mesh.pendingRoster')}</SettingsNote> : null}
            <SettingsRow label={t('mesh.leave')} description={t('mesh.leaveHint')}>
              <Button size="small" variant="secondary" onClick={() => setDialog({ kind: 'leave', group })}>{t('mesh.leave')}</Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
      ))}

      {mesh.groups.length ? (
        <SettingsGroup label={t('mesh.thisDeviceSettings')}>
          <SettingsCard>
            <SettingsRow label={t('mesh.useRelay')} description={t('mesh.useRelayHint')}>
              <Switch size="sm" aria-label={t('mesh.useRelay')} isSelected={mesh.relayEnabled} onChange={mesh.setRelayEnabled} />
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
      ) : null}

      {dialog?.kind === 'node' ? (
        <NodeDialog
          member={dialog.member}
          busy={busy}
          error={error}
          onClose={close}
          onSave={(patch) => void run(() => mesh.updateNode(dialog.group.groupId, dialog.member.id, patch))}
        />
      ) : null}

      <CreateDialog
        isOpen={dialog?.kind === 'create'}
        busy={busy}
        error={error}
        onClose={close}
        onCreate={(name) => {
          setBusy(true);
          setError('');
          // The recovery words replace the dialog: they are shown once.
          mesh.createGroup(name).then(({ recoveryWords }) => {
            setBusy(false);
            setDialog({ kind: 'recovery', words: recoveryWords });
          }, (failure: unknown) => {
            setError(failure instanceof Error ? failure.message : t('mesh.actionFailed'));
            setBusy(false);
          });
        }}
      />
      <RecoveryDialog words={dialog?.kind === 'recovery' ? dialog.words : null} onClose={close} />
      <JoinDialog
        isOpen={dialog?.kind === 'join'}
        onClose={close}
        onJoin={(invite) => {
          close();
          void mesh.joinGroup(invite);
        }}
      />
      <InviteDialog group={dialog?.kind === 'invite' ? dialog.group : null} onClose={close} />
      {dialog?.kind === 'addBackend' ? (
        <AddBackendDialog
          session={session}
          group={dialog.group}
          busy={busy}
          error={error}
          onClose={close}
          onAddPaired={(profileId) => void run(() => mesh.addPairedBackend(dialog.group.groupId, profileId))}
          onAddWithCode={(url, code) => void run(() => mesh.addBackendWithCode(dialog.group.groupId, url, code))}
        />
      ) : null}
      <ConfirmDialog
        isOpen={dialog?.kind === 'approve'}
        onOpenChange={(open) => { if (!open) close(); }}
        title={t('mesh.approveTitle', { name: dialog?.kind === 'approve' ? dialog.request.deviceName : '' })}
        description={t('mesh.approveHint')}
        confirmLabel={t('mesh.approve')}
        cancelLabel={t('common.cancel')}
        isPending={busy}
        onConfirm={() => { if (dialog?.kind === 'approve') void run(() => mesh.approveJoin(dialog.request)); }}
      >
        {dialog?.kind === 'approve' ? (
          <div className="flex flex-col gap-2">
            <span className="font-mono text-title-3-semibold text-text-primary">{dialog.request.verificationCode}</span>
            <span className="text-body-2-regular text-text-secondary">{dialog.request.deviceId}</span>
            {error ? <Alert status="danger" title={error} /> : null}
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={dialog?.kind === 'remove'}
        onOpenChange={(open) => { if (!open) close(); }}
        title={t('mesh.removeTitle', { name: dialog?.kind === 'remove' ? dialog.member.name : '' })}
        description={dialog?.kind === 'remove' && dialog.member.kind === 'node' ? t('mesh.removeNodeHint') : t('mesh.removeDeviceHint')}
        confirmLabel={t('mesh.remove')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        isPending={busy}
        onConfirm={() => { if (dialog?.kind === 'remove') void run(() => mesh.removeMember(dialog.group.groupId, dialog.member.id)); }}
      >
        {lostWorkspaces.length || error ? (
          <div className="flex flex-col gap-3">
            <LostWorkspacesNote workspaces={lostWorkspaces} />
            {error ? <Alert status="danger" title={error} /> : null}
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={dialog?.kind === 'leave'}
        onOpenChange={(open) => { if (!open) close(); }}
        title={t('mesh.leaveTitle', { name: dialog?.kind === 'leave' ? dialog.group.name : '' })}
        description={dialog?.kind === 'leave' && dialog.group.members.filter((member) => member.kind === 'device').length <= 1 ? t('mesh.dissolveHint') : t('mesh.leaveConfirmHint')}
        confirmLabel={t('mesh.leave')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        isPending={busy}
        onConfirm={() => { if (dialog?.kind === 'leave') void run(() => mesh.leaveGroup(dialog.group.groupId)); }}
      >
        {lostWorkspaces.length || error ? (
          <div className="flex flex-col gap-3">
            <LostWorkspacesNote workspaces={lostWorkspaces} />
            {error ? <Alert status="danger" title={error} /> : null}
          </div>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={dialog?.kind === 'forgetLeaving'}
        onOpenChange={(open) => { if (!open) close(); }}
        title={t('mesh.forgetLeavingTitle', { name: dialog?.kind === 'forgetLeaving' ? dialog.group.name : '' })}
        description={t('mesh.forgetLeavingHint')}
        confirmLabel={t('mesh.forgetLeaving')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        isPending={busy}
        onConfirm={() => { if (dialog?.kind === 'forgetLeaving') void run(() => mesh.forgetLeavingGroup(dialog.group.groupId)); }}
      >
        {lostWorkspaces.length || error ? (
          <div className="flex flex-col gap-3">
            <LostWorkspacesNote workspaces={lostWorkspaces} />
            {error ? <Alert status="danger" title={error} /> : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

/** "5 分钟前" / "2 hours ago". */
function relativeTime(at: number): string {
  const format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes > -60) return format.format(Math.min(minutes, 0), 'minute');
  const hours = Math.round(minutes / 60);
  if (hours > -24) return format.format(hours, 'hour');
  return format.format(Math.round(hours / 24), 'day');
}

/** A roster name the nodes accept (TodeX_backend `validate_device_name`):
 * 1 to 80 characters, no control or bidirectional formatting characters.
 * Callers trim it first. */
function isValidMemberName(name: string): boolean {
  const length = [...name].length;
  return length > 0 && length <= 80 && !/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(name);
}

/** A node's group settings: name, hub, pinned addresses and relaying. */
function NodeDialog({ member, busy, error, onClose, onSave }: {
  member: MeshMemberView;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (patch: { name?: string; addresses: string[]; relay: MeshRelayRole; relayTarget: boolean; hub: boolean }) => void;
}) {
  const t = useT();
  // The roster names the node for the whole group, in place of the name
  // the backend reported when it joined.
  const [name, setName] = useState(member.name);
  const trimmedName = name.trim();
  const nameValid = isValidMemberName(trimmedName);
  const [addresses, setAddresses] = useState<string[]>(member.addresses ?? []);
  const [draft, setDraft] = useState('');
  const [relay, setRelay] = useState<MeshRelayRole>(member.relay ?? 'allowed');
  const [relayTarget, setRelayTarget] = useState(member.relayTarget !== false);
  const [hub, setHub] = useState(member.hub === true);
  // A hub others cannot reach is no use: say so, but let the user decide.
  const reachable = addresses.length > 0 || Boolean(member.info?.urls.some(isShareableMeshAddress));
  const candidate = draft.trim().replace(/\/+$/, '');
  const canAdd = isShareableMeshAddress(candidate) && !addresses.includes(candidate) && addresses.length < 16;
  return (
    <Modal
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.nodeSettings', { name: member.name })}
      description={t('mesh.nodeSettingsHint')}
      footer={(
        <>
          <Button size="small" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="small" disabled={busy || !nameValid} onClick={() => onSave({ ...(trimmedName !== member.name ? { name: trimmedName } : {}), addresses, relay, relayTarget, hub })}>{t('mesh.save')}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        <Input
          label={t('mesh.nodeName')}
          name="mesh-node-name"
          size="small"
          value={name}
          onChange={setName}
          isInvalid={!nameValid}
          hint={nameValid ? t('mesh.nodeNameHint') : t('mesh.nodeNameInvalid')}
        />
        <SettingsCard>
          <SettingsRow label={t('mesh.hub')} description={member.hubCapable ? t('mesh.hubHint') : t('mesh.hubUnsupported')}>
            <Switch size="sm" aria-label={t('mesh.hub')} isDisabled={!member.hubCapable} isSelected={hub} onChange={setHub} />
          </SettingsRow>
        </SettingsCard>
        {hub && !reachable ? <Alert status="warning" title={t('mesh.hubNoAddress')} /> : null}
        <SettingsGroup label={t('mesh.pinnedAddresses')} description={t('mesh.pinnedAddressesHint')}>
          <SettingsCard>
            {addresses.map((address) => (
              <SettingsRow key={address} label={<span className="font-mono text-body-2-regular">{address}</span>}>
                <IconAction icon={IconDeleteBinLine} size="sm" aria-label={t('mesh.removeAddress', { address })} onClick={() => setAddresses(addresses.filter((item) => item !== address))} />
              </SettingsRow>
            ))}
            <SettingsRow label={<Input aria-label={t('mesh.newAddress')} name="mesh-address" size="small" placeholder="https://nas.example.net:7345" value={draft} onChange={setDraft} />}>
              <Button size="small" variant="secondary" disabled={!canAdd} onClick={() => { setAddresses([...addresses, candidate]); setDraft(''); }}>{t('mesh.addAddress')}</Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
        <SettingsCard>
          <SettingsRow label={t('mesh.relayRole')} description={hub ? t('mesh.relayRoleHub') : t('mesh.relayRoleHint')}>
            <Select aria-label={t('mesh.relayRole')} selectedKey={hub ? 'preferred' : relay} isDisabled={hub} triggerClassName="h-8 w-auto gap-1 rounded-lg px-2 py-1.5" onSelectionChange={(value) => { if (value === 'preferred' || value === 'allowed' || value === 'denied') setRelay(value); }}>
              <SelectItem id="preferred" textValue={t('mesh.relayPreferred')}>{t('mesh.relayPreferred')}</SelectItem>
              <SelectItem id="allowed" textValue={t('mesh.relayAllowed')}>{t('mesh.relayAllowed')}</SelectItem>
              <SelectItem id="denied" textValue={t('mesh.relayDenied')}>{t('mesh.relayDenied')}</SelectItem>
            </Select>
          </SettingsRow>
          <SettingsRow label={t('mesh.relayTarget')} description={t('mesh.relayTargetHint')}>
            <Switch size="sm" aria-label={t('mesh.relayTarget')} isSelected={relayTarget} onChange={setRelayTarget} />
          </SettingsRow>
        </SettingsCard>
        {error ? <Alert status="danger" title={error} /> : null}
      </div>
    </Modal>
  );
}

function JoinProgress({ session }: { session: MeshSettingsSession }) {
  const t = useT();
  const progress = session.meshGroups.joinProgress;
  if (progress.status === 'error') {
    return (
      <Alert
        status="danger"
        title={t('mesh.joinFailed')}
        description={progress.error}
        actions={<Button size="small" variant="secondary" onClick={session.meshGroups.cancelJoin}>{t('common.close')}</Button>}
      />
    );
  }
  return (
    <SettingsGroup label={t('mesh.joiningTitle')}>
      <SettingsCard>
        {progress.status === 'waiting' ? (
          <SettingsRow label={t('mesh.waitingApproval', { name: progress.nodeName })} description={t('mesh.waitingApprovalHint')}>
            <span className="font-mono text-title-3-semibold text-text-primary">{progress.verificationCode}</span>
            <Button size="small" variant="secondary" onClick={session.meshGroups.cancelJoin}>{t('common.cancel')}</Button>
          </SettingsRow>
        ) : (
          <SettingsRow label={t('mesh.connecting')}>
            <Spinner />
            <Button size="small" variant="secondary" onClick={session.meshGroups.cancelJoin}>{t('common.cancel')}</Button>
          </SettingsRow>
        )}
      </SettingsCard>
    </SettingsGroup>
  );
}

function CreateDialog({ isOpen, busy, error, onClose, onCreate }: {
  isOpen: boolean; busy: boolean; error: string; onClose: () => void; onCreate: (name: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const valid = name.trim().length > 0 && name.trim().length <= 80;
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.createTitle')}
      description={t('mesh.createHint')}
      footer={(
        <>
          <Button size="small" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="small" disabled={!valid || busy} onClick={() => onCreate(name)}>{t('mesh.create')}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <Input aria-label={t('mesh.groupName')} name="group-name" size="small" placeholder={t('mesh.groupNamePlaceholder')} value={name} onChange={setName} />
        {error ? <Alert status="danger" title={error} /> : null}
      </div>
    </Modal>
  );
}

function RecoveryDialog({ words, onClose }: { words: string[] | null; onClose: () => void }) {
  const t = useT();
  return (
    <Modal
      isOpen={Boolean(words)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.recoveryTitle')}
      description={t('mesh.recoveryHint')}
      isDismissable={false}
      footer={<Button size="small" onClick={onClose}>{t('mesh.recoverySaved')}</Button>}
    >
      <ol aria-label={t('history.recoveryWords')} className="grid grid-cols-3 gap-x-3 gap-y-1 font-mono text-caption-1-regular text-text-primary sm:grid-cols-4">
        {(words ?? []).map((word, index) => <li key={index}><span className="text-text-tertiary">{index + 1}.</span> {word}</li>)}
      </ol>
    </Modal>
  );
}

function JoinDialog({ isOpen, onClose, onJoin }: { isOpen: boolean; onClose: () => void; onJoin: (invite: string) => void }) {
  const t = useT();
  const [invite, setInvite] = useState('');
  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.joinTitle')}
      description={t('mesh.joinHint')}
      footer={(
        <>
          <Button size="small" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="small" disabled={!invite.trim()} onClick={() => { onJoin(invite); setInvite(''); }}>{t('mesh.join')}</Button>
        </>
      )}
    >
      <Textarea aria-label={t('mesh.inviteLabel')} rows={5} placeholder={t('mesh.invitePlaceholder')} value={invite} onChange={setInvite} />
    </Modal>
  );
}

function InviteDialog({ group, onClose }: { group: MeshGroupView | null; onClose: () => void }) {
  const t = useT();
  return (
    <Modal
      isOpen={Boolean(group)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.inviteTitle', { name: group?.name ?? '' })}
      description={t('mesh.inviteHint')}
      footer={<Button size="small" onClick={onClose}>{t('common.close')}</Button>}
    >
      {group ? (
        <div className="flex flex-col gap-3">
          {group.inviteQr ? (
            <div className="flex flex-col items-center gap-2">
              <QrCode text={group.inviteQr.text} label={t('mesh.inviteQr')} className="h-72 w-72" />
              {group.inviteQr.trimmed ? <p className="text-center text-body-2-regular text-text-secondary">{t('mesh.inviteQrTrimmed')}</p> : null}
            </div>
          ) : null}
          <CodeBlock code={group.invite} title={t('mesh.inviteLabel')} codeClassName="whitespace-pre-wrap break-all" />
        </div>
      ) : null}
    </Modal>
  );
}

function AddBackendDialog({ session, group, busy, error, onClose, onAddPaired, onAddWithCode }: {
  session: MeshSettingsSession;
  group: MeshGroupView;
  busy: boolean;
  error: string;
  onClose: () => void;
  onAddPaired: (profileId: string) => void;
  onAddWithCode: (url: string, code: string) => void;
}) {
  const t = useT();
  // Paired point-to-point backends that are connected and support groups,
  // except an IPC backend that already is a node of this group.
  const nodeIds = new Set(group.members.filter((member) => member.kind === 'node').map((member) => member.id));
  const paired = session.backendConnections.filter((profile) => !profile.mesh && !profile.disabled && profile.transportVerified
    && !nodeIds.has(session.meshGroups.ipcNodeIds[profile.id] ?? '')
    && session.backendLinkStatus[profile.id]?.state === 'open' && session.backendLinkStatus[profile.id]?.serverVersion?.mesh === 1);
  const [mode, setMode] = useState<'paired' | 'code'>(paired.length ? 'paired' : 'code');
  const [selected, setSelected] = useState(paired[0]?.id ?? '');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const canAdd = mode === 'paired' ? Boolean(selected) : /^https?:\/\//i.test(url.trim()) && isMeshJoinCode(code);
  return (
    <Modal
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('mesh.addBackendTitle', { name: group.name })}
      description={mode === 'paired' ? t('mesh.addPairedHint') : t('mesh.addCodeHint')}
      footer={(
        <>
          <Button size="small" variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            size="small"
            disabled={!canAdd || busy}
            onClick={() => (mode === 'paired' ? onAddPaired(selected) : onAddWithCode(url.trim(), code))}
          >
            {busy ? t('mesh.adding') : t('mesh.addBackend')}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl aria-label={t('mesh.addBackend')} selectedKeys={[mode]} onSelectionChange={(keys) => { const next = [...keys][0]; if (next === 'paired' || next === 'code') setMode(next); }}>
          <SegmentedControlItem id="paired">{t('mesh.addPaired')}</SegmentedControlItem>
          <SegmentedControlItem id="code">{t('mesh.addWithCode')}</SegmentedControlItem>
        </SegmentedControl>
        {mode === 'paired' ? (
          paired.length ? (
            <RadioGroup aria-label={t('mesh.addPaired')} value={selected || null} onChange={setSelected}>
              {paired.map((profile) => (
                <RadioCard key={profile.id} value={profile.id} title={profile.name} description={profile.serverUrl} />
              ))}
            </RadioGroup>
          ) : <p className="text-body-regular text-text-secondary">{t('mesh.noPairedBackends')}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <Input aria-label={t('settings.serverUrl')} name="mesh-url" size="small" placeholder="http://192.168.1.20:7345" value={url} onChange={setUrl} />
            <Input aria-label={t('mesh.joinCode')} name="mesh-code" size="small" placeholder="XXXX-XXXX-XXXX-XXXX" value={code} onChange={setCode} />
            <p className="text-body-2-regular text-text-secondary">{t('mesh.joinCodeHint')}</p>
          </div>
        )}
        {busy ? <Spinner /> : null}
        {error ? <Alert status="danger" title={error} /> : null}
      </div>
    </Modal>
  );
}
