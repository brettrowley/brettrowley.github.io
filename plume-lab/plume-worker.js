// Background worker: builds every simulation step and posts each one back as it's
// done, so the page stays responsive. The functions come from plume-core.js.
importScripts('/plume-lab/plume-core.js');
onmessage = e => {
  const { max, steps } = e.data;
  for (let k = 0; k < steps; k++) {
    const r = buildStep(max, k);
    postMessage(r, [r.positions.buffer, r.values.buffer]);
  }
};
