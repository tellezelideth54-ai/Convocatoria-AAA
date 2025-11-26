"use client";

import Image from "next/image";
import React, { useState } from "react";

export default function Page() {
  const [code, setCode] = useState("");
  const [result, setResult] = useState("");
  const [loading, setLoading] = useState(false);
  const [lang, setLang] = useState('javascript');
  const [resultObj, setResultObj] = useState<any | null>(null);
  const [alert, setAlert] = useState<{ type: 'error' | 'warning' | 'info'; message: string } | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  function detectLanguageHint(code: string): 'python' | 'c' | 'unknown' {
    const t = code.trim();
    if (!t) return 'unknown';
    const hasDef = /\bdef\s+\w+\s*\(/.test(t);
    const hasImport = /\bimport\s+\w+/.test(t);
    const hasColonDef = /:\s*$/m.test(t) || /\belif\b|\bexcept\b|\bwith\b/.test(t);
    const hasHashComment = /^\s*#/.test(t);
    const hasInclude = /#include\s*</.test(t);
    const hasPrintf = /printf\s*\(/.test(t);
    const hasSemicolon = /;\s*(?:\n|$)/.test(t);
    const hasMain = /\bint\s+main\s*\(|\bmain\s*\(/.test(t);

    if (hasDef || hasImport || hasColonDef || (hasHashComment && !hasSemicolon)) return 'python';
    if (hasInclude || hasPrintf || hasSemicolon || hasMain) return 'c';
    return 'unknown';
  }

  const handleAnalyze = () => {
    setAlert(null);
    setLoading(true);
    setResult("");
    setResultObj(null);

    if (!code.trim()) {
      setLoading(false);
      setAlert({ type: 'warning', message: 'No hay código. Por favor pega tu código antes de analizar.' });
      return;
    }
    if (code.length > 20000) {
      setAlert({ type: 'warning', message: 'El código es muy grande; el análisis puede tardar o fallar por límites de servidor.' });
    }

    if (!['javascript', 'js', 'typescript', 'ts', 'python', 'py', 'c'].includes(lang)) {
      setAlert({ type: 'info', message: `El lenguaje "${lang}" aún no está soportado en este endpoint.` });
      return;
    }

    const hint = detectLanguageHint(code);
    if ((lang === 'c' || lang === 'cpp') && hint === 'python') {
      setLoading(false);
      setAlert({ type: 'error', message: 'Parece que has pegado código Python pero has seleccionado C — corrige el lenguaje antes de analizar.' });
      return;
    }
    if ((lang === 'python' || lang === 'py') && hint === 'c') {
      setLoading(false);
      setAlert({ type: 'error', message: 'Parece que has pegado código C pero has seleccionado Python — corrige el lenguaje antes de analizar.' });
      return;
    }

    fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, lang }),
    })
        .then(async res => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setAlert({ type: 'error', message: json?.error || `Error en el análisis (status ${res.status})` });
          setResult('');
          setResultObj(null);
          throw new Error(json?.error || `Error en el análisis (status ${res.status})`);
        }
        setResultObj(json);
        setResult(JSON.stringify(json, null, 2));
      })
        .catch(err => {
        const msg = err?.message || 'Error inesperado';
        if (!alert) setAlert({ type: 'error', message: msg });
        setResult('Error: ' + msg);
      })
      .finally(() => setLoading(false));
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-blue-100 via-green-100 to-blue-200 p-4">
      <div className="w-full max-w-xl bg-white rounded-xl shadow-lg p-8 flex flex-col gap-6">
        <h1 className="text-3xl font-bold text-blue-700 mb-2 text-center">Analizador de Complejidad</h1>
        {alert && (
          <div className={`w-full rounded-md p-3 ${alert.type === 'error' ? 'bg-red-50 border border-red-200 text-red-800' : alert.type === 'warning' ? 'bg-yellow-50 border border-yellow-200 text-yellow-800' : 'bg-blue-50 border border-blue-200 text-blue-800'}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="text-sm">{alert.message}</div>
              <button className="text-sm font-semibold" onClick={() => setAlert(null)}>Cerrar</button>
            </div>
          </div>
        )}
        <p className="text-green-700 text-center mb-4">Pega tu código y analiza su complejidad temporal</p>
        <textarea
          className="border-2 border-blue-300 rounded-lg p-3 text-gray-800 focus:outline-none focus:border-green-400 transition min-h-[120px] resize-none bg-blue-50"
          placeholder="Pega aquí tu código..."
          value={code}
          onChange={e => setCode(e.target.value)}
        />
        <div className="flex gap-2 items-center">
          <select
            value={lang}
            onChange={e => setLang(e.target.value)}
            className={`border rounded px-2 py-1 transition ${['python','py','c'].includes(lang) ? 'text-green-700 bg-green-50 border-green-200' : 'text-zinc-800 bg-white'}`}
          >
            <option value="javascript" style={{ color: '#0f172a' }}>JavaScript</option>
            <option value="typescript" style={{ color: '#0f172a' }}>TypeScript</option>
            <option value="python" style={{ color: '#166534' }}>Python</option>
            <option value="c" style={{ color: '#166534' }}>C</option>
          </select>
          <button
            className={`text-white font-semibold py-2 px-6 rounded-lg shadow transition ${loading ? 'opacity-60 cursor-wait bg-blue-400' : 'bg-gradient-to-r from-blue-500 to-green-400 hover:from-blue-600 hover:to-green-500'}`}
            onClick={handleAnalyze}
            disabled={loading}
          >
            {loading ? 'Analizando...' : 'Analizar'}
          </button>
        </div>
        {resultObj && (
          <div className="mt-4 grid grid-cols-3 gap-4">
            <div className="bg-blue-50 border border-blue-100 rounded p-3 text-center">
              <div className="text-sm text-zinc-600">Big‑O</div>
              <div className="text-2xl font-bold text-blue-700">{resultObj.bigO}</div>
            </div>
            <div className="bg-green-50 border border-green-100 rounded p-3 text-center">
              <div className="text-sm text-zinc-600">T(N) — Promedio</div>
              <div className="text-2xl font-bold text-green-700">{resultObj.tN_avg || resultObj.tN}</div>
            </div>
            <div className="bg-yellow-50 border border-yellow-100 rounded p-3 text-center">
              <div className="text-sm text-zinc-600">Mejor / Peor</div>
              <div className="text-lg text-green-700">Mejor: {resultObj.tN_best || resultObj.tN}</div>
              <div className="text-lg text-red-600">Peor: {resultObj.tN_worst || resultObj.tN}</div>
            </div>
          </div>
        )}
        {resultObj && (
          <div className="mt-3 flex items-center gap-3">
            <button
              className="text-sm text-blue-600 underline"
              onClick={() => setShowDetails(s => !s)}
            >
              {showDetails ? 'Ocultar detalles' : 'Mostrar detalles'}
            </button>
            <div className="text-sm text-zinc-500">(Explicaciones lógicas sobre Big‑O y Θ)</div>
          </div>
        )}
        {showDetails && resultObj && (
          <div className="mt-4 bg-white border rounded p-4 text-sm text-zinc-800">
            <div className="mb-2"><strong>Big‑O (Límite superior):</strong> {resultObj.bigO}</div>
            <div className="mb-2"><strong>T(N) Promedio (Θ):</strong> {resultObj.tN_avg || resultObj.tN}</div>
            <div className="mb-2"><strong>Mejor caso (Θ):</strong> {resultObj.tN_best || resultObj.tN}</div>
            <div className="mb-4"><strong>Peor caso (Θ/O):</strong> {resultObj.tN_worst || resultObj.tN}</div>

            <div className="mt-2">
              {(() => {
                const best = resultObj.tN_best || resultObj.tN;
                const avg = resultObj.tN_avg || resultObj.tN;
                const worst = resultObj.tN_worst || resultObj.tN;
                const bigO = resultObj.bigO || '';
                const expl: string[] = [];

                if (worst === best) {
                  expl.push(`Si el mejor y el peor caso son ${best}, entonces el promedio también suele ser ${best}.`);
                } else {
                  expl.push(`Mejor: ${best}. Promedio: ${avg}. Peor: ${worst}.`);
                }

                if (worst && bigO) {
                  expl.push(`Si el peor caso es ${worst}, entonces el límite superior (Big‑O) no puede ser peor que O(...) correspondiente.`);
                }

                if (bigO.includes('n') && worst && worst === 'Θ(1)') {
                  expl.push(`Nota: El análisis indicó Big‑O ${bigO} pero el peor caso es ${worst}. Revise la consistencia del análisis.`);
                }

                return expl.map((s, i) => <div key={i} className="mb-2">{s}</div>);
              })()}
            </div>
          </div>
        )}
        {!resultObj && result && (
          <div className="mt-4 text-green-800">{result}</div>
        )}
      </div>
    </main>
  );
}
