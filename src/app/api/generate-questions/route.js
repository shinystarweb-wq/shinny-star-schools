const DEFAULT_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.6-27b", "openai/gpt-oss-20b"];

function extractQuestions(rawText) {
  const cleaned = String(rawText || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) throw new Error("The AI did not return a question list.");
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("The AI returned an empty list.");

  return parsed
    .filter((q) => q && q.question && q.option_a && q.option_b && q.option_c && q.option_d && q.correct_answer)
    .map((q) => ({
      question: String(q.question).trim(),
      option_a: String(q.option_a).trim(),
      option_b: String(q.option_b).trim(),
      option_c: String(q.option_c).trim(),
      option_d: String(q.option_d).trim(),
      correct_answer: String(q.correct_answer).trim().toLowerCase().charAt(0),
    }))
    .filter((q) => ["a", "b", "c", "d"].includes(q.correct_answer));
}

export async function POST(request) {
  const { topicList } = await request.json();

  const keys = [
    process.env.GROQ_API_KEY_1,
    process.env.GROQ_API_KEY_2,
    process.env.GROQ_API_KEY_3,
    process.env.GROQ_API_KEY_4,
  ].filter(Boolean);

  if (keys.length === 0) {
    return Response.json({ error: "No AI API keys configured on the server." }, { status: 500 });
  }

  const validTopics = (topicList || []).filter((t) => t.name && t.name.trim());
  if (validTopics.length === 0) {
    return Response.json({ error: "No valid topics provided." }, { status: 400 });
  }

  const models = [process.env.GROQ_MODEL, ...DEFAULT_MODELS].filter(Boolean).filter((m, i, arr) => arr.indexOf(m) === i);

  const topicBreakdown = validTopics.map((t) => t.count + " " + t.difficulty + " questions on \"" + t.name.trim() + "\"").join("; ");
  const totalCount = validTopics.reduce((sum, t) => sum + (parseInt(t.count) || 0), 0);

  const prompt = "Generate exactly the following multiple choice exam questions: " + topicBreakdown +
    ". Total questions: " + totalCount +
    ". Respond ONLY with a valid JSON array, no other text, no markdown formatting. Each item must have this exact shape: " +
    '{"question": "...", "option_a": "...", "option_b": "...", "option_c": "...", "option_d": "...", "correct_answer": "a"}' +
    ' where correct_answer is one of "a", "b", "c", "d". Make sure exactly one option is correct and the correct answer is varied across questions.';

  let lastError = "";

  for (const model of models) {
    for (const key of keys) {
      try {
        const body = {
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.7,
          max_completion_tokens: 6000,
        };
        if (model.startsWith("openai/gpt-oss")) body.reasoning_effort = "low";

        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + key,
          },
          body: JSON.stringify(body),
        });

        if (response.status === 429) {
          lastError = "Rate limited on a key for " + model + ", trying the next one...";
          continue;
        }

        if (!response.ok) {
          const errText = await response.text();
          lastError = model + ": " + errText;
          if (errText.includes("model_not_found") || errText.includes("decommissioned") || response.status === 404) break;
          continue;
        }

        const data = await response.json();
        const questions = extractQuestions(data.choices?.[0]?.message?.content);
        if (questions.length > 0) return Response.json({ questions, model });
        lastError = model + ": no usable questions in the reply.";
      } catch (err) {
        lastError = model + ": " + err.message;
        continue;
      }
    }
  }

  return Response.json({ error: "Could not generate questions. Last error: " + lastError }, { status: 500 });
}