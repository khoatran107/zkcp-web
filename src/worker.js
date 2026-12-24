import { prove, verify } from "./core/zkboo.js";

onmessage = async ({ data: { op, args } }) => {
  try {
    const result = await { prove, verify }[op](...args, (progress) => postMessage({ progress }));
    postMessage({ result });
  } catch (e) { postMessage({ error: e.message }); }
};
