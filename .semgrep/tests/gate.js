// Test cases for .semgrep/rules/gate.yaml (semgrep --test).
async function handler(question, controller) {
  const send = o => controller.enqueue(JSON.stringify(o));
  const events = [];
  let held = null;
  for await (const ev of runAgent(question)) {
    events.push(ev);
    if (ev.type === 'answer') { held = ev; continue; }
    if (ev.type === 'judge') {
      const shown = visitorView(held, ev);
      // ok: ungated-model-output
      send(shown.answer);
      continue;
    }
    // ok: ungated-model-output
    if (ev.type === 'transcript') { send(visitorTranscript(ev, events)); continue; }
    // ok: ungated-model-output
    send(traceEvent(ev));
    // ruleid: ungated-model-output
    send(ev);
    // ruleid: ungated-model-output
    send({ type: 'answer', text: ev.text });
  }
  // ruleid: ungated-model-output
  send(held);
}

async function direct(llm) {
  const res = await llm.chat.completions.create({ model: 'm', messages: [] });
  // ruleid: ungated-model-output, model-output-read-outside-agent
  return json(200, { answer: res.choices[0].message.content });
}

async function directBody(llm) {
  const res = await llm.chat.completions.create({ model: 'm', messages: [] });
  // ruleid: model-output-read-outside-agent
  const text = res.choices[0].message.content;
  // ruleid: ungated-model-output
  return { status: 200, jsonBody: { text } };
}

function safe() {
  // ok: ungated-model-output
  return json(503, { error: 'unavailable', message: 'The live agent is unavailable right now.' });
}

function readsCompletion(res) {
  // ruleid: model-output-read-outside-agent
  return res.choices[0].message.content;
}
