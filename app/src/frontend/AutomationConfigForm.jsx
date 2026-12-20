import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Stack, Label, Textfield, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';

const DEFAULTS = {
  issueKey: '{{issue.key}}',
  agentText: '{{agentResponse}}',
};

const App = () => {
  const context = useProductContext();
  const [values, setValues] = useState(DEFAULTS);
  const [loaded, setLoaded] = useState(false);

  // Restore saved config once context is available.
  useEffect(() => {
    if (!context || loaded) return;
    const saved = (context.extension && context.extension.config) || {};
    const merged = {
      issueKey: saved.issueKey || DEFAULTS.issueKey,
      agentText: saved.agentText || DEFAULTS.agentText,
    };
    setValues(merged);
    setLoaded(true);
    view.submit(merged).catch(() => {});
  }, [context]);

  const update = (key) => (e) => {
    const next = { ...values, [key]: e.target.value };
    setValues(next);
    view.submit(next).catch(() => {});
  };

  return (
    <Stack space="space.150">
      <Label labelFor="issueKey">Issue key</Label>
      <Textfield id="issueKey" value={values.issueKey} onChange={update('issueKey')} />
      <Label labelFor="agentText">Agent response</Label>
      <Textfield id="agentText" value={values.agentText} onChange={update('agentText')} />
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
