import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Code,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tag,
  TagGroup,
  Text,
  Tooltip,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const REASON_LABELS = {
  NO_LINKS: 'No Confluence links',
  ALL_VISIBLE: 'Visible to full audience',
  AUDIENCE_CANNOT_VIEW: 'Audience cannot view linked page',
  EMPTY_AGENT_RESPONSE: 'Empty agent response',
  UNRENDERED_SMART_VALUE: 'Unrendered smart value',
  RESPONSE_TOO_LARGE: 'Response exceeds 20,000 characters',
  BAD_INPUT: 'Invalid issue key',
  UNSUPPORTED_CONFLUENCE_URL: 'Unsupported Confluence URL format',
  FOREIGN_CONFLUENCE_URL: 'External Confluence site URL',
  AUDIENCE_UNVERIFIED: 'Issue audience unverified',
  PERMISSION_UNVERIFIED: 'Page permission unverified',
  CHECK_BUDGET_EXCEEDED: 'Verification budget exceeded',
  AUDIT_FAILED: 'Audit log write failed',
  INTERNAL_ERROR: 'Unexpected verification error',
};

const DECISION_APPEARANCE = {
  ALLOW: 'success',
  BLOCK: 'removed',
  HOLD: 'moved',
};

const pageContainerStyles = xcss({
  maxWidth: '1080px',
  paddingBlock: 'space.300',
  paddingInline: 'space.200',
});

const headerStyles = xcss({
  paddingBottom: 'space.250',
  borderBottomWidth: 'border.width',
  borderBottomStyle: 'solid',
  borderBottomColor: 'color.border',
});

const metricCardStyles = xcss({
  flex: '1',
  minWidth: '220px',
  backgroundColor: 'elevation.surface',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'border.radius.200',
  padding: 'space.250',
});

const sectionStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'border.radius.200',
  padding: 'space.250',
});

const holdCardStyles = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
});

const centerStateStyles = xcss({
  paddingBlock: 'space.600',
  paddingInline: 'space.300',
});

function formatReason(reasonCode) {
  if (!reasonCode) return 'Unknown';
  return REASON_LABELS[reasonCode] || reasonCode;
}

function formatShortAuditKey(auditKey) {
  if (!auditKey || typeof auditKey !== 'string') return '—';
  if (auditKey.length <= 16) return auditKey;
  const prefix = auditKey.startsWith('audit:') ? 'audit:' : '';
  return `${prefix}…:${auditKey.slice(-8)}`;
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatExpiry(expiresAt) {
  if (!expiresAt) return 'No expiry recorded';
  const ms = Date.parse(expiresAt) - Date.now();
  if (Number.isNaN(ms)) return 'Unknown expiry';
  if (ms <= 0) return 'Expired';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 1) {
    return `${hours}h ${minutes}m remaining`;
  }
  if (minutes >= 1) {
    return `${minutes}m remaining`;
  }
  return '< 1m remaining';
}

function describeActionResult(action, issueKey, res) {
  if (!res || typeof res !== 'object') {
    return {
      appearance: 'error',
      title: 'Action failed',
      message: 'Received an unexpected response from the LeakGuard resolver.',
      auditKey: null,
    };
  }

  if (res.error === 'FORBIDDEN') {
    return {
      appearance: 'warning',
      title: 'Jira administrators only',
      message: 'You do not have Jira administrator permission to resolve holds.',
      auditKey: null,
    };
  }

  if (res.error) {
    return {
      appearance: 'error',
      title: 'Unable to complete action',
      message: `Resolver returned ${res.error}. Please refresh and try again.`,
      auditKey: null,
    };
  }

  const reasonSuffix = res.reasonCode ? ` (${formatReason(res.reasonCode)})` : '';
  const auditKey = res.auditKey || null;

  if (action === 'approve') {
    switch (res.status) {
      case 'PUBLISHED':
        return {
          appearance: 'success',
          title: `Re-verified and published to ${issueKey}`,
          message:
            'Live Confluence permissions passed for the full issue audience. The held response has been posted and its temporary draft deleted.',
          auditKey,
        };
      case 'BLOCKED':
        return {
          appearance: 'warning',
          title: 'Re-verified: still blocked — not published',
          message: `Live permission check denied access for at least one audience member${reasonSuffix}. Nothing was posted to ${issueKey}, and the temporary draft was removed.`,
          auditKey,
        };
      case 'STILL_HELD':
        return {
          appearance: 'information',
          title: 'Re-verified: still held — not published',
          message: `Permissions could not be verified yet${reasonSuffix}. The hold remains pending in the queue for ${issueKey}.`,
          auditKey,
        };
      case 'PUBLISH_UNKNOWN':
        return {
          appearance: 'warning',
          title: `Publication status unconfirmed for ${issueKey}`,
          message:
            'Comment publication status could not be confirmed; check the Jira issue before reposting. Automatic retries are disabled to prevent duplicate comments.',
          auditKey,
        };
      case 'EXPIRED':
        return {
          appearance: 'information',
          title: 'Hold expired',
          message: `The 24-hour window for ${issueKey} elapsed before re-verification. Its temporary draft was removed.`,
          auditKey,
        };
      case 'ALREADY_RESOLVED':
        return {
          appearance: 'information',
          title: 'Hold already resolved',
          message: `This hold for ${issueKey} was already handled by another administrator.`,
          auditKey,
        };
      case 'NOT_FOUND':
        return {
          appearance: 'information',
          title: 'Hold not found',
          message: `No pending hold record was found for ${issueKey}.`,
          auditKey,
        };
      default:
        return {
          appearance: 'information',
          title: `Re-verification result: ${res.status || 'UNKNOWN'}`,
          message: `Completed with status ${res.status || 'UNKNOWN'}${reasonSuffix}.`,
          auditKey,
        };
    }
  }

  // reject action
  switch (res.status) {
    case 'REJECTED':
      return {
        appearance: 'information',
        title: `Hold rejected for ${issueKey}`,
        message: 'The temporary draft was discarded and nothing was posted to the issue.',
        auditKey,
      };
    case 'ALREADY_RESOLVED':
      return {
        appearance: 'information',
        title: 'Hold already resolved',
        message: `This hold for ${issueKey} was already handled by another administrator.`,
        auditKey,
      };
    case 'NOT_FOUND':
      return {
        appearance: 'information',
        title: 'Hold not found',
        message: `No pending hold record was found for ${issueKey}.`,
        auditKey,
      };
    default:
      return {
        appearance: 'information',
        title: `Reject result: ${res.status || 'UNKNOWN'}`,
        message: `Completed with status ${res.status || 'UNKNOWN'}.`,
        auditKey,
      };
  }
}

const MetricCard = ({ label, value, caption, lozengeText, lozengeAppearance }) => (
  <Box xcss={metricCardStyles}>
    <Stack space="space.100">
      <Inline spread="space-between" alignBlock="center">
        <Text size="small" weight="semibold" color="color.text.subtle">
          {label}
        </Text>
        <Lozenge appearance={lozengeAppearance}>{lozengeText}</Lozenge>
      </Inline>
      <Heading as="h2" size="xlarge">
        {String(value)}
      </Heading>
      <Text size="small" color="color.text.subtlest">
        {caption}
      </Text>
    </Stack>
  </Box>
);

const AuditKeyChip = ({ auditKey, copiedKey, copyFallbackKey, onCopy }) => {
  if (!auditKey) {
    return (
      <Text size="small" color="color.text.subtlest">
        —
      </Text>
    );
  }
  const isCopied = copiedKey === auditKey;
  const isFallback = copyFallbackKey === auditKey;

  return (
    <Inline space="space.075" alignBlock="center" shouldWrap>
      <Tooltip content={auditKey}>
        <Code>{isFallback ? auditKey : formatShortAuditKey(auditKey)}</Code>
      </Tooltip>
      <Button appearance="subtle" spacing="compact" onClick={() => onCopy(auditKey)}>
        {isCopied ? 'Copied' : isFallback ? 'Select to copy' : 'Copy'}
      </Button>
    </Inline>
  );
};

const HoldQueueItem = ({
  hold,
  busyAction,
  feedback,
  copiedKey,
  copyFallbackKey,
  onCopy,
  onApprove,
  onReject,
}) => {
  const isBusy = Boolean(busyAction);
  const pageIds = Array.isArray(hold.pageIds) ? hold.pageIds : [];
  const expiryText = formatExpiry(hold.expiresAt);
  const isExpired = expiryText === 'Expired';

  return (
    <Box xcss={holdCardStyles}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text weight="bold">{hold.issueKey}</Text>
            <Lozenge appearance="moved" isBold>
              HOLD
            </Lozenge>
            <Text weight="medium">{formatReason(hold.reasonCode)}</Text>
            <Code>{hold.reasonCode}</Code>
          </Inline>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={isExpired ? 'removed' : 'default'}>{expiryText}</Lozenge>
            <Text size="small" color="color.text.subtlest">
              Expires {formatTimestamp(hold.expiresAt)}
            </Text>
          </Inline>
        </Inline>

        <Inline space="space.200" alignBlock="center" shouldWrap>
          <Inline space="space.075" alignBlock="center" shouldWrap>
            <Text size="small" color="color.text.subtle">
              Confluence Pages:
            </Text>
            {pageIds.length > 0 ? (
              <TagGroup>
                {pageIds.map((pid) => (
                  <Tag key={pid} text={String(pid)} isRemovable={false} />
                ))}
              </TagGroup>
            ) : (
              <Text size="small" color="color.text.subtlest">
                None recorded
              </Text>
            )}
          </Inline>
          {hold.auditKey ? (
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Text size="small" color="color.text.subtle">
                Audit Key:
              </Text>
              <AuditKeyChip
                auditKey={hold.auditKey}
                copiedKey={copiedKey}
                copyFallbackKey={copyFallbackKey}
                onCopy={onCopy}
              />
            </Inline>
          ) : null}
        </Inline>

        <Inline space="space.100" alignBlock="center">
          <LoadingButton
            appearance="primary"
            isLoading={busyAction === 'approve'}
            isDisabled={isBusy}
            onClick={() => onApprove(hold)}
          >
            Recheck &amp; Publish
          </LoadingButton>
          <LoadingButton
            appearance="subtle"
            isLoading={busyAction === 'reject'}
            isDisabled={isBusy}
            onClick={() => onReject(hold)}
          >
            Reject
          </LoadingButton>
        </Inline>

        {feedback ? (
          <SectionMessage appearance={feedback.appearance} title={feedback.title}>
            <Stack space="space.075">
              <Text size="small">{feedback.message}</Text>
              {feedback.auditKey ? (
                <Inline space="space.075" alignBlock="center" shouldWrap>
                  <Text size="small" color="color.text.subtle">
                    Audit Key:
                  </Text>
                  <AuditKeyChip
                    auditKey={feedback.auditKey}
                    copiedKey={copiedKey}
                    copyFallbackKey={copyFallbackKey}
                    onCopy={onCopy}
                  />
                </Inline>
              ) : null}
            </Stack>
          </SectionMessage>
        ) : null}
      </Stack>
    </Box>
  );
};

const AdminPage = () => {
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);

  // Per-hold in-flight action: { [holdId]: 'approve' | 'reject' }
  const [busyMap, setBusyMap] = useState({});
  // Inline feedback for holds that remain in the queue (e.g. STILL_HELD)
  const [itemFeedback, setItemFeedback] = useState({});
  // Banner feedback for the most recent resolved hold action
  const [queueNotice, setQueueNotice] = useState(null);
  // Copy button feedback for Recent Decisions audit keys
  const [copiedKey, setCopiedKey] = useState(null);
  const [copyFallbackKey, setCopyFallbackKey] = useState(null);

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);

    try {
      const res = await invoke('getDashboard');
      if (res && res.error === 'FORBIDDEN') {
        setForbidden(true);
        setDashboard(null);
        return;
      }
      if (!res || res.error) {
        setLoadError((res && res.error) || 'INTERNAL_ERROR');
        return;
      }
      setForbidden(false);
      setDashboard({
        metrics: res.metrics || { allowed24h: 0, blocked24h: 0, pendingHolds: 0 },
        pendingHolds: Array.isArray(res.pendingHolds) ? res.pendingHolds : [],
        publishUnknown: Array.isArray(res.publishUnknown) ? res.publishUnknown : [],
        recentDecisions: Array.isArray(res.recentDecisions) ? res.recentDecisions : [],
      });
      setLastUpdated(new Date().toISOString());
    } catch {
      setLoadError('INTERNAL_ERROR');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleHoldAction = useCallback(
    async (action, hold) => {
      const { holdId, issueKey } = hold;
      setBusyMap((prev) => ({ ...prev, [holdId]: action }));

      try {
        const resolverName = action === 'approve' ? 'approveHold' : 'rejectHold';
        const res = await invoke(resolverName, { holdId });

        if (res && res.error === 'FORBIDDEN') {
          setForbidden(true);
          return;
        }

        const feedback = describeActionResult(action, issueKey, res);

        if (res && res.status === 'STILL_HELD') {
          setItemFeedback((prev) => ({ ...prev, [holdId]: feedback }));
          setQueueNotice(null);
        } else {
          setQueueNotice(feedback);
          setItemFeedback((prev) => {
            const next = { ...prev };
            delete next[holdId];
            return next;
          });
        }

        await loadDashboard({ silent: true });
      } catch {
        setItemFeedback((prev) => ({
          ...prev,
          [holdId]: {
            appearance: 'error',
            title: 'Request failed',
            message: 'Could not reach the LeakGuard resolver. Please try again.',
            auditKey: null,
          },
        }));
      } finally {
        setBusyMap((prev) => {
          const next = { ...prev };
          delete next[holdId];
          return next;
        });
      }
    },
    [loadDashboard]
  );

  const handleCopyAuditKey = useCallback(async (auditKey) => {
    if (!auditKey) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(auditKey);
        setCopyFallbackKey(null);
        setCopiedKey(auditKey);
        setTimeout(() => {
          setCopiedKey((curr) => (curr === auditKey ? null : curr));
        }, 2000);
        return;
      }
    } catch {
      // Fall through to manual copy hint when clipboard is restricted by iframe policy.
    }
    setCopyFallbackKey(auditKey);
    setTimeout(() => {
      setCopyFallbackKey((curr) => (curr === auditKey ? null : curr));
    }, 3000);
  }, []);

  const decisionTableHead = useMemo(
    () => ({
      cells: [
        { key: 'decision', content: 'Decision' },
        { key: 'issue', content: 'Issue' },
        { key: 'reason', content: 'Reason' },
        { key: 'pages', content: 'Pages' },
        { key: 'time', content: 'Time' },
        { key: 'auditKey', content: 'Audit Key (Rovo explain)' },
      ],
    }),
    []
  );

  const decisionTableRows = useMemo(() => {
    const rows = (dashboard && dashboard.recentDecisions) || [];
    return rows.map((item, index) => {
      const key = item.auditKey || `${item.issueKey || 'row'}-${index}`;
      const pageIds = Array.isArray(item.pageIds) ? item.pageIds : [];

      return {
        key,
        cells: [
          {
            key: 'decision',
            content: (
              <Lozenge appearance={DECISION_APPEARANCE[item.decision] || 'default'} isBold>
                {item.decision || 'UNKNOWN'}
              </Lozenge>
            ),
          },
          {
            key: 'issue',
            content: <Text weight="semibold">{item.issueKey || '—'}</Text>,
          },
          {
            key: 'reason',
            content: (
              <Stack space="space.025">
                <Text weight="medium">{formatReason(item.reasonCode)}</Text>
                <Code>{item.reasonCode || '—'}</Code>
              </Stack>
            ),
          },
          {
            key: 'pages',
            content:
              pageIds.length > 0 ? (
                <Inline space="space.050" shouldWrap>
                  {pageIds.map((pid) => (
                    <Code key={pid}>{String(pid)}</Code>
                  ))}
                </Inline>
              ) : (
                <Text size="small" color="color.text.subtlest">
                  —
                </Text>
              ),
          },
          {
            key: 'time',
            content: (
              <Text size="small" color="color.text.subtle">
                {formatTimestamp(item.ts)}
              </Text>
            ),
          },
          {
            key: 'auditKey',
            content: (
              <AuditKeyChip
                auditKey={item.auditKey}
                copiedKey={copiedKey}
                copyFallbackKey={copyFallbackKey}
                onCopy={handleCopyAuditKey}
              />
            ),
          },
        ],
      };
    });
  }, [dashboard, copiedKey, copyFallbackKey, handleCopyAuditKey]);

  if (loading) {
    return (
      <Box xcss={centerStateStyles}>
        <Stack space="space.200" alignInline="center">
          <Spinner size="large" label="Loading LeakGuard dashboard" />
          <Text color="color.text.subtle">Loading LeakGuard audit and hold queue…</Text>
        </Stack>
      </Box>
    );
  }

  if (forbidden) {
    return (
      <Box xcss={pageContainerStyles}>
        <Box xcss={sectionStyles}>
          <EmptyState
            header="Jira admins only"
            description="LeakGuard's hold queue and audit dashboard are restricted to Jira site administrators. Contact a Jira administrator if you need access."
          />
        </Box>
      </Box>
    );
  }

  if (loadError && !dashboard) {
    return (
      <Box xcss={pageContainerStyles}>
        <SectionMessage appearance="error" title="Could not load LeakGuard dashboard">
          <Stack space="space.150">
            <Text>
              The admin resolver returned <Code>{loadError}</Code>. Check your permissions or try
              again.
            </Text>
            <Box>
              <Button appearance="primary" onClick={() => loadDashboard()}>
                Retry
              </Button>
            </Box>
          </Stack>
        </SectionMessage>
      </Box>
    );
  }

  const metrics = (dashboard && dashboard.metrics) || {
    allowed24h: 0,
    blocked24h: 0,
    pendingHolds: 0,
  };
  const pendingHolds = (dashboard && dashboard.pendingHolds) || [];
  const publishUnknown = (dashboard && dashboard.publishUnknown) || [];

  return (
    <Box xcss={pageContainerStyles}>
      <Stack space="space.300">
        {/* Header */}
        <Box xcss={headerStyles}>
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center">
                <Heading as="h1" size="large">
                  LeakGuard
                </Heading>
                <Lozenge appearance="inprogress">Admin</Lozenge>
              </Inline>
              <Text color="color.text.subtle">
                Confluence permission gate for Jira Automation &amp; Rovo — content-free audit and
                re-verification queue.
              </Text>
            </Stack>
            <Inline space="space.150" alignBlock="center">
              {lastUpdated ? (
                <Text size="small" color="color.text.subtlest">
                  Updated {formatTimestamp(lastUpdated)}
                </Text>
              ) : null}
              <LoadingButton
                appearance="subtle"
                isLoading={refreshing}
                onClick={() => loadDashboard({ silent: true })}
              >
                Refresh
              </LoadingButton>
            </Inline>
          </Inline>
        </Box>

        {loadError ? (
          <SectionMessage appearance="warning" title="Refresh warning">
            <Text size="small">
              Showing the last loaded snapshot. Latest refresh returned <Code>{loadError}</Code>.
            </Text>
          </SectionMessage>
        ) : null}

        {/* Summary Metrics */}
        <Stack space="space.100">
          <Inline space="space.200" shouldWrap>
            <MetricCard
              label="Allowed (24h)"
              value={metrics.allowed24h}
              caption="Verified visible to full issue audience"
              lozengeText="ALLOW"
              lozengeAppearance="success"
            />
            <MetricCard
              label="Blocked (24h)"
              value={metrics.blocked24h}
              caption="Restricted Confluence links prevented"
              lozengeText="BLOCK"
              lozengeAppearance="removed"
            />
            <MetricCard
              label="Needs review"
              value={metrics.pendingHolds}
              caption="Awaiting administrator recheck"
              lozengeText={metrics.pendingHolds > 0 ? 'ACTION' : 'CLEAR'}
              lozengeAppearance={metrics.pendingHolds > 0 ? 'moved' : 'default'}
            />
          </Inline>
          <Text size="small" color="color.text.subtlest">
            Counts from latest 100 audit events.
          </Text>
        </Stack>

        {/* Unconfirmed Publications Warning */}
        {publishUnknown.length > 0 ? (
          <SectionMessage
            appearance="warning"
            title="Publish unconfirmed — check Jira issue before reposting"
          >
            <Stack space="space.100">
              <Text size="small">
                Automatic retries are disabled to prevent duplicate comments. Confirm directly on
                each Jira issue whether the comment posted:
              </Text>
              {publishUnknown.map((item, idx) => (
                <Inline
                  key={item.holdId || `${item.issueKey || 'unknown'}-${idx}`}
                  space="space.100"
                  alignBlock="center"
                  shouldWrap
                >
                  <Text size="small" weight="bold">
                    {item.issueKey || 'Unknown issue'}
                  </Text>
                  <Text size="small" color="color.text.subtle">
                    {formatTimestamp(item.resolvedAt || item.createdAt)}
                  </Text>
                  {item.auditKey ? (
                    <AuditKeyChip
                      auditKey={item.auditKey}
                      copiedKey={copiedKey}
                      copyFallbackKey={copyFallbackKey}
                      onCopy={handleCopyAuditKey}
                    />
                  ) : null}
                </Inline>
              ))}
            </Stack>
          </SectionMessage>
        ) : null}

        {/* Needs review */}
        <Box xcss={sectionStyles}>
          <Stack space="space.200">
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center">
                <Heading as="h2" size="medium">
                  Needs review
                </Heading>
                <Badge appearance={pendingHolds.length > 0 ? 'important' : 'default'}>
                  {pendingHolds.length}
                </Badge>
              </Inline>
              <Text size="small" color="color.text.subtle">
                Rechecking verifies live Confluence permissions before publishing — restricted agent
                text is never shown.
              </Text>
            </Stack>

            {queueNotice ? (
              <SectionMessage appearance={queueNotice.appearance} title={queueNotice.title}>
                <Stack space="space.075">
                  <Text size="small">{queueNotice.message}</Text>
                  {queueNotice.auditKey ? (
                    <Inline space="space.075" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtle">
                        Audit Key:
                      </Text>
                      <AuditKeyChip
                        auditKey={queueNotice.auditKey}
                        copiedKey={copiedKey}
                        copyFallbackKey={copyFallbackKey}
                        onCopy={handleCopyAuditKey}
                      />
                    </Inline>
                  ) : null}
                </Stack>
              </SectionMessage>
            ) : null}

            {pendingHolds.length === 0 ? (
              <EmptyState
                header="Nothing needs review"
                description="All held automation responses have been rechecked, rejected, or expired."
              />
            ) : (
              <Stack space="space.150">
                {pendingHolds.map((hold) => (
                  <HoldQueueItem
                    key={hold.holdId}
                    hold={hold}
                    busyAction={busyMap[hold.holdId]}
                    feedback={itemFeedback[hold.holdId]}
                    copiedKey={copiedKey}
                    copyFallbackKey={copyFallbackKey}
                    onCopy={handleCopyAuditKey}
                    onApprove={(h) => handleHoldAction('approve', h)}
                    onReject={(h) => handleHoldAction('reject', h)}
                  />
                ))}
              </Stack>
            )}
          </Stack>
        </Box>

        {/* Activity */}
        <Box xcss={sectionStyles}>
          <Stack space="space.200">
            <Stack space="space.050">
              <Heading as="h2" size="medium">
                Activity
              </Heading>
              <Text size="small" color="color.text.subtle">
                Latest 25 content-free audit records — copy any Audit Key to explain a stop in Rovo.
              </Text>
            </Stack>

            <DynamicTable
              head={decisionTableHead}
              rows={decisionTableRows}
              rowsPerPage={10}
              isLoading={refreshing}
              emptyView={
                <EmptyState
                  header="No activity yet"
                  description="Content-free audit entries appear here as LeakGuard evaluates Jira Automation responses."
                />
              }
            />
          </Stack>
        </Box>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <AdminPage />
  </React.StrictMode>
);
