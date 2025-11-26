import { NextResponse } from 'next/server';
import { parse } from '@babel/parser';
import fs from 'fs';
import path from 'path';

let WebTreeSitterModule: any = null;

type Analysis = {
  loops: number;
  functions: number;
  maxLoopDepth: number;
  recursion: boolean;
};

function detectLanguageHint(code: string): 'python' | 'c' | 'unknown' {
  const t = (code || '').trim();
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

function analyzeAST(ast: any) {
  let globalLoops = 0;
  let globalMaxLoopDepth = 0;
  const functionsFound: Array<any> = [];

  const functionStack: Array<number> = []; 

  function pushFunction(name: string | null) {
    const idx = functionsFound.length;
    functionsFound.push({
      name,
      params: [] as string[],
      loops: 0,
      maxLoopDepth: 0,
      currentLoopDepth: 0,
      recursionCalls: 0,
      calls: [] as string[],
      splitArray: false,
      recursionDivisor: undefined as number | undefined,
      subtractOne: false,
      linearWork: false,
    });
    functionStack.push(idx);
    return idx;
  }

  function popFunction() {
    functionStack.pop();
  }

  function currentFunc() {
    if (!functionStack.length) return null;
    return functionsFound[functionStack[functionStack.length - 1]];
  }

  function walk(node: any) {
    if (!node || typeof node !== 'object') return;
    const t = node.type;

    if (
      t === 'FunctionDeclaration' ||
      t === 'FunctionExpression' ||
      t === 'ArrowFunctionExpression'
    ) {
      const name = node.id && node.id.name ? node.id.name : null;
      pushFunction(name);
      const f = currentFunc();
      if (f && node.params && Array.isArray(node.params)) {
        f.params = node.params.map((p: any) => (p && p.type === 'Identifier' ? p.name : null)).filter(Boolean);
      }
      walk(node.body || node);
      popFunction();
      return;
    }

    if (
      t === 'ForStatement' ||
      t === 'WhileStatement' ||
      t === 'DoWhileStatement' ||
      t === 'ForOfStatement' ||
      t === 'ForInStatement'
    ) {
      globalLoops++;
      globalMaxLoopDepth = Math.max(globalMaxLoopDepth, (currentFunc() && currentFunc().currentLoopDepth + 1) || 1);
      const func = currentFunc();
      if (func) {
        func.loops++;
        func.currentLoopDepth++;
        func.maxLoopDepth = Math.max(func.maxLoopDepth, func.currentLoopDepth);
      }

      walk(node.body || node);

      if (func) {
        func.currentLoopDepth--;
      }
      return;
    }

    if (t === 'CallExpression') {
      const callee = node.callee;
      const func = currentFunc();
      if (callee && callee.type === 'Identifier' && func) {
        const called = callee.name;
        func.calls.push(called);
        if (func.name && called === func.name) {
          func.recursionCalls++;
          const args = node.arguments || [];
          if (args.length) {
            const first = args[0];
            if (first && first.type === 'BinaryExpression') {
              if (first.operator === '/' && first.right && first.right.type === 'NumericLiteral') {
                const val = Number(first.right.value || first.right.raw || first.right.extra?.raw);
                if (!Number.isNaN(val) && val > 1) func.recursionDivisor = val;
              }
              if (first.operator === '-' && first.right && first.right.type === 'NumericLiteral') {
                const val = Number(first.right.value || first.right.raw || first.right.extra?.raw);
                if (!Number.isNaN(val) && val === 1) func.subtractOne = true;
              }
            }
          }
        }
      }
      if (callee && callee.type === 'MemberExpression' && func) {
        const prop = (callee as any).property;
        if (prop && (prop.name === 'slice' || prop.name === 'splice')) {
          func.splitArray = true;
        }
        if ((callee as any).object && (callee as any).object.name === 'Math' && (callee as any).property && (callee as any).property.name === 'floor') {
          func.splitArray = true;
        }
      }
    }

    if (t === 'ExpressionStatement' || t === 'ReturnStatement') {
      const func = currentFunc();
      if (func) func.linearWork = func.linearWork || false;
    }

    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const c of child) walk(c);
      } else if (child && typeof child === 'object' && child.type) {
        walk(child);
      }
    }
  }

  walk(ast.program || ast);

  function computeComplexity(func: any, allFuncs: any[]) {
    let bigO = 'O(1)';
    let tN = 'T(n) = Θ(1)';
    let tN_short = 'Θ(1)';

    if (func.recursionCalls && func.recursionCalls > 0) {
      const a = func.recursionCalls || 1;
      const b = func.recursionDivisor;
      if (func.splitArray && a >= 2) {
        let combineIsLinear = false;
        if (func.maxLoopDepth >= 1 || func.loops > 0) combineIsLinear = true;
        for (const calledName of func.calls || []) {
          const helper = allFuncs.find((ff: any) => ff.name === calledName);
          if (helper && (helper.maxLoopDepth >= 1 || helper.loops > 0)) {
            combineIsLinear = true;
            break;
          }
          if (calledName === 'merge') {
            combineIsLinear = true;
            break;
          }
        }

        if (combineIsLinear) {
          bigO = 'O(n log n)';
          tN = 'T(n) = Θ(n log n) (divide-and-conquer with linear combine)';
          tN_short = 'Θ(n log n)';
        } else {
          bigO = 'Recursion with splitting detected';
          tN = 'Divide-and-conquer detected; combine cost unknown (assume Θ(n) for typical combines)';
          tN_short = 'Θ(n log n)';
        }
      } else if (b && b > 1 && a > 0) {
        const exponent = Math.log(a) / Math.log(b);
        const rounded = Math.abs(Math.round(exponent) - exponent) < 0.15 ? Math.round(exponent) : Number(exponent.toFixed(2));
        if (rounded === 1) {
          if (func.maxLoopDepth >= 1) {
            bigO = 'O(n log n)';
            tN = 'T(n) = Θ(n log n) (divide-and-conquer with linear combine)';
            tN_short = 'Θ(n log n)';
          } else {
            bigO = 'O(n)';
            tN = 'T(n) = Θ(n) (divide-and-conquer with a = b)';
            tN_short = 'Θ(n)';
          }
        } else {
          bigO = `O(n^${rounded})`;
          tN = `T(n) = Θ(n^${rounded}) (approx from a=${a}, b=${b})`;
          tN_short = `Θ(n^${rounded})`;
        }
      } else if (func.subtractOne && func.recursionCalls === 1) {
        bigO = 'O(n)';
        tN = 'T(n) = Θ(n) (linear recursion T(n)=T(n-1)+O(1))';
        tN_short = 'Θ(n)';
      } else if (func.recursionCalls >= 2 && !b) {
        bigO = `O(${func.recursionCalls}^n)`;
        tN = `Exponential recursion detected (≈ ${func.recursionCalls}^n)`;
        tN_short = `Θ(${func.recursionCalls}^n)`;
      } else {
        bigO = 'Recursion detected';
        tN = 'Recurrence detected; exact T(n) depends on recurrence (heuristic unknown)';
        tN_short = 'Θ(n)';
      }
    } else if (func.maxLoopDepth && func.maxLoopDepth > 0) {
      const d = func.maxLoopDepth;
      bigO = d === 1 ? 'O(n)' : `O(n^${d})`;
      tN = d === 1 ? 'T(n) = Θ(n) (single loop)' : `T(n) = Θ(n^${d}) (nested loops depth ${d})`;
      tN_short = d === 1 ? 'Θ(n)' : `Θ(n^${d})`;
    } else if (func.loops && func.loops > 0) {
      bigO = 'O(n)';
      tN = 'T(n) = Θ(n) (loop detected)';
      tN_short = 'Θ(n)';
    }

    let tN_best_short = tN_short;
    let tN_avg_short = tN_short;
    let tN_worst_short = tN_short;

    if (tN_short && tN_short.includes('^n')) {
      tN_best_short = 'Θ(1)';
      tN_avg_short = tN_short;
      tN_worst_short = tN_short;
    }

    return { bigO, tN, tN_short, tN_best_short, tN_avg_short, tN_worst_short };
  }

  const perFunction = functionsFound.map((f: any) => ({
    name: f.name,
    loops: f.loops,
    maxLoopDepth: f.maxLoopDepth,
    recursionCalls: f.recursionCalls,
    recursionDivisor: f.recursionDivisor,
    subtractOne: f.subtractOne,
    calls: f.calls,
    splitArray: f.splitArray,
    params: f.params,
    complexity: computeComplexity(f, functionsFound),
  }));

  let overallBigO = 'O(1)';
  let overallTN = 'T(n) = Θ(1)';
  let overallBest = 'Θ(1)';
  let overallAvg = 'Θ(1)';
  let overallWorst = 'Θ(1)';

  if (globalMaxLoopDepth > 0) {
    overallBigO = globalMaxLoopDepth === 1 ? 'O(n)' : `O(n^${globalMaxLoopDepth})`;
    overallTN = globalMaxLoopDepth === 1 ? 'Θ(n)' : `Θ(n^${globalMaxLoopDepth})`;
    overallWorst = overallTN;
    overallAvg = overallTN;
  }

  const orderValue = (s: string) => {
    if (!s) return 1;
    if (s.includes('^')) return 10 + Number(s.split('^')[1] || 0);
    if (s.includes('log')) return 5;
    if (s.includes('n')) return 3;
    if (s.includes('Exponential') || s.includes('^n')) return 100;
    return 1;
  };

  perFunction.forEach((f: any) => {
    const val = orderValue(f.complexity.bigO || f.complexity);
    const cur = orderValue(overallBigO);
    if (val > cur) {
      overallBigO = f.complexity.bigO;
      overallTN = f.complexity.tN_short || f.complexity.tN || f.complexity;
      overallBest = f.complexity.tN_best_short || f.complexity.tN_short || f.complexity.tN;
      overallAvg = f.complexity.tN_avg_short || f.complexity.tN_short || f.complexity.tN;
      overallWorst = f.complexity.tN_worst_short || f.complexity.tN_short || f.complexity.tN;
    }
  });

  return {
    global: { loops: globalLoops, maxLoopDepth: globalMaxLoopDepth },
    functions: perFunction,
    overall: { bigO: overallBigO, tN: overallTN, tN_best: overallBest, tN_avg: overallAvg, tN_worst: overallWorst },
  };
}

let treeSitterInitialized = false;
const languageCache: Record<string, any> = {};

async function ensureTreeSitter() {
  if (treeSitterInitialized) return;
  const mod = await import('web-tree-sitter');
  const moduleNs = (mod && (mod as any).default) || mod;
  if (!moduleNs) throw new Error('Failed to load web-tree-sitter module');
  if (!moduleNs.Parser || typeof moduleNs.Parser.init !== 'function' || !moduleNs.Language || typeof moduleNs.Language.load !== 'function') {
    throw new Error('web-tree-sitter module did not expose expected Parser/Language API');
  }
  WebTreeSitterModule = moduleNs;
  await WebTreeSitterModule.Parser.init();
  treeSitterInitialized = true;
}

async function loadTreeSitterLanguage(langKey: string, wasmFilename: string) {
  if (languageCache[langKey]) return languageCache[langKey];
  const wasmPath = path.join(process.cwd(), 'public', 'grammars', wasmFilename);
  if (!fs.existsSync(wasmPath)) throw new Error(`Missing grammar: ${wasmPath}`);
  if (!WebTreeSitterModule) throw new Error('Tree-sitter module not initialized');
  const Lang = await WebTreeSitterModule.Language.load(wasmPath);
  languageCache[langKey] = Lang;
  return Lang;
}

function walkTreeSitter(node: any, cb: (n: any) => void) {
  if (!node) return;
  cb(node);
  for (let i = 0; i < node.childCount; i++) {
    const c = node.child(i);
    if (c) walkTreeSitter(c, cb);
  }
}

async function analyzeWithTreeSitter(code: string, lang: string) {
  await ensureTreeSitter();
  const ParserCtor = WebTreeSitterModule.Parser;
  const parser = new ParserCtor();
  let Lang: any;
  if (lang === 'python' || lang === 'py') {
    Lang = await loadTreeSitterLanguage('python', 'tree-sitter-python.wasm');
  } else if (lang === 'c') {
    Lang = await loadTreeSitterLanguage('c', 'tree-sitter-c.wasm');
  } else {
    throw new Error('Tree-sitter language not supported');
  }
  parser.setLanguage(Lang);
  const tree = parser.parse(code);

  const functionsFound: any[] = [];
  let globalLoops = 0;
  let globalMaxLoopDepth = 0;

  const functionStack: number[] = [];

  function pushFunction(name: string | null) {
    const idx = functionsFound.length;
    functionsFound.push({
      name,
      params: [],
      loops: 0,
      maxLoopDepth: 0,
      currentLoopDepth: 0,
      recursionCalls: 0,
      calls: [] as string[],
      splitArray: false,
      recursionDivisor: undefined,
      subtractOne: false,
      linearWork: false,
    });
    functionStack.push(idx);
    return idx;
  }
  function popFunction() { functionStack.pop(); }
  function currentFunc() { if (!functionStack.length) return null; return functionsFound[functionStack[functionStack.length - 1]]; }

  const loopNodeTypes = new Set(['for_statement', 'while_statement', 'for', 'while']);
  const funcDefNodeTypes = new Set(['function_definition', 'function_definition', 'function_declaration', 'function_definition']);
  const callNodeTypes = new Set(['call', 'call_expression', 'call_expression']);

  walkTreeSitter(tree.rootNode, (n: any) => {
    const t = n.type;
    if (t === 'function_definition' || t === 'function_declaration') {
      let name: string | null = null;
      const nameNode = n.childForFieldName && n.childForFieldName('name') ? n.childForFieldName('name') : null;
      if (nameNode && nameNode.type === 'identifier') name = nameNode.text;
      pushFunction(name);
      return;
    }

    if (loopNodeTypes.has(t)) {
      globalLoops++;
      const func = currentFunc();
      if (func) {
        func.loops++;
        func.currentLoopDepth++;
        func.maxLoopDepth = Math.max(func.maxLoopDepth, func.currentLoopDepth);
      }
      globalMaxLoopDepth = Math.max(globalMaxLoopDepth, (currentFunc() && currentFunc().currentLoopDepth) || 1);
      return;
    }

    if (callNodeTypes.has(t)) {
      const func = currentFunc();
      if (!func) return;
      let calledName: string | null = null;
      const child = n.firstChild;
      if (child) {
        if (child.type === 'identifier' || child.type === 'scoped_identifier' || child.type === 'field_expression') {
          calledName = child.text;
        } else if (child.type === 'attribute' && child.lastChild) {
          calledName = child.lastChild.text;
        }
      }
      if (calledName) {
        func.calls.push(calledName);
        if (func.name && calledName === func.name) func.recursionCalls++;
      }
    }
  });

  for (const f of functionsFound) {
    if (!f.maxLoopDepth) f.maxLoopDepth = f.currentLoopDepth || 0;
  }

  const perFunction = functionsFound.map((f: any) => ({
    name: f.name,
    loops: f.loops,
    maxLoopDepth: f.maxLoopDepth,
    recursionCalls: f.recursionCalls,
    recursionDivisor: f.recursionDivisor,
    subtractOne: f.subtractOne,
    calls: f.calls,
    splitArray: f.splitArray,
    params: f.params,
    _raw: f,
  }));

  return { global: { loops: globalLoops, maxLoopDepth: globalMaxLoopDepth }, functions: perFunction };
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const code: string = body.code || '';
    const lang: string = (body.lang || 'javascript').toLowerCase();

    if (!code) {
      return NextResponse.json({ ok: false, error: 'No code provided' }, { status: 400 });
    }

    const hint = detectLanguageHint(code);
    if ((lang === 'c' || lang === 'cpp') && hint === 'python') {
      return NextResponse.json({ ok: false, error: 'El código enviado parece Python pero se seleccionó C. Corrige el lenguaje.' }, { status: 400 });
    }
    if ((lang === 'python' || lang === 'py') && hint === 'c') {
      return NextResponse.json({ ok: false, error: 'El código enviado parece C pero se seleccionó Python. Corrige el lenguaje.' }, { status: 400 });
    }

    if (lang === 'javascript' || lang === 'js' || lang === 'typescript' || lang === 'ts') {
      const plugins: any[] = ['classProperties', 'dynamicImport', 'optionalChaining', 'nullishCoalescingOperator'];
      if (lang === 'typescript' || lang === 'ts') plugins.push('typescript');
      plugins.push('jsx');

      const ast = parse(code, { sourceType: 'module', plugins });
      const analysis = analyzeAST(ast);

      const bigO = analysis?.overall?.bigO || 'O(1)';
      const tN = analysis?.overall?.tN || 'Θ(1)';
      const tN_best = analysis?.overall?.tN_best || tN;
      const tN_avg = analysis?.overall?.tN_avg || tN;
      const tN_worst = analysis?.overall?.tN_worst || tN;

      return NextResponse.json({ ok: true, analysis, bigO, tN, tN_best, tN_avg, tN_worst });
    }

    if (lang === 'python' || lang === 'py' || lang === 'c') {
      try {
        const tsResult = await analyzeWithTreeSitter(code, lang);

        function computeComplexityLocal(func: any, allFuncs: any[]) {
          let bigO = 'O(1)';
          let tN = 'T(n) = Θ(1)';
          let tN_short = 'Θ(1)';

          if (func.recursionCalls && func.recursionCalls > 0) {
            const a = func.recursionCalls || 1;
            const b = func.recursionDivisor;
            if (func.splitArray && a >= 2) {
              let combineIsLinear = false;
              if (func.maxLoopDepth >= 1 || func.loops > 0) combineIsLinear = true;
              for (const calledName of func.calls || []) {
                const helper = allFuncs.find((ff: any) => ff.name === calledName);
                if (helper && (helper.maxLoopDepth >= 1 || helper.loops > 0)) {
                  combineIsLinear = true;
                  break;
                }
                if (calledName === 'merge') {
                  combineIsLinear = true;
                  break;
                }
              }

              if (combineIsLinear) {
                bigO = 'O(n log n)';
                tN = 'T(n) = Θ(n log n) (divide-and-conquer with linear combine)';
                tN_short = 'Θ(n log n)';
              } else {
                bigO = 'Recursion with splitting detected';
                tN = 'Divide-and-conquer detected; combine cost unknown (assume Θ(n) for typical combines)';
                tN_short = 'Θ(n log n)';
              }
            } else if (b && b > 1 && a > 0) {
              const exponent = Math.log(a) / Math.log(b);
              const rounded = Math.abs(Math.round(exponent) - exponent) < 0.15 ? Math.round(exponent) : Number(exponent.toFixed(2));
              if (rounded === 1) {
                if (func.maxLoopDepth >= 1) {
                  bigO = 'O(n log n)';
                  tN = 'T(n) = Θ(n log n) (divide-and-conquer with linear combine)';
                  tN_short = 'Θ(n log n)';
                } else {
                  bigO = 'O(n)';
                  tN = 'T(n) = Θ(n) (divide-and-conquer with a = b)';
                  tN_short = 'Θ(n)';
                }
              } else {
                bigO = `O(n^${rounded})`;
                tN = `T(n) = Θ(n^${rounded}) (approx from a=${a}, b=${b})`;
                tN_short = `Θ(n^${rounded})`;
              }
            } else if (func.subtractOne && func.recursionCalls === 1) {
              bigO = 'O(n)';
              tN = 'T(n) = Θ(n) (linear recursion T(n)=T(n-1)+O(1))';
              tN_short = 'Θ(n)';
            } else if (func.recursionCalls >= 2 && !b) {
              bigO = `O(${func.recursionCalls}^n)`;
              tN = `Exponential recursion detected (≈ ${func.recursionCalls}^n)`;
              tN_short = `Θ(${func.recursionCalls}^n)`;
            } else {
              bigO = 'Recursion detected';
              tN = 'Recurrence detected; exact T(n) depends on recurrence (heuristic unknown)';
              tN_short = 'Θ(n)';
            }
          } else if (func.maxLoopDepth && func.maxLoopDepth > 0) {
            const d = func.maxLoopDepth;
            bigO = d === 1 ? 'O(n)' : `O(n^${d})`;
            tN = d === 1 ? 'T(n) = Θ(n) (single loop)' : `T(n) = Θ(n^${d}) (nested loops depth ${d})`;
            tN_short = d === 1 ? 'Θ(n)' : `Θ(n^${d})`;
          } else if (func.loops && func.loops > 0) {
            bigO = 'O(n)';
            tN = 'T(n) = Θ(n) (loop detected)';
            tN_short = 'Θ(n)';
          }

          let tN_best_short = tN_short;
          let tN_avg_short = tN_short;
          let tN_worst_short = tN_short;

          if (tN_short && tN_short.includes('^n')) {
            tN_best_short = 'Θ(1)';
            tN_avg_short = tN_short;
            tN_worst_short = tN_short;
          }

          return { bigO, tN, tN_short, tN_best_short, tN_avg_short, tN_worst_short };
        }

        const perFunction = tsResult.functions.map((f: any) => ({
          name: f.name,
          loops: f.loops,
          maxLoopDepth: f.maxLoopDepth,
          recursionCalls: f.recursionCalls,
          recursionDivisor: f.recursionDivisor,
          subtractOne: f.subtractOne,
          calls: f.calls,
          splitArray: f.splitArray,
          params: f.params,
          complexity: computeComplexityLocal(f, tsResult.functions),
        }));

        let overallBigO = 'O(1)';
        let overallTN = 'T(n) = Θ(1)';
        let overallBest = 'Θ(1)';
        let overallAvg = 'Θ(1)';
        let overallWorst = 'Θ(1)';

        if (tsResult.global && tsResult.global.maxLoopDepth > 0) {
          overallBigO = tsResult.global.maxLoopDepth === 1 ? 'O(n)' : `O(n^${tsResult.global.maxLoopDepth})`;
          overallTN = tsResult.global.maxLoopDepth === 1 ? 'Θ(n)' : `Θ(n^${tsResult.global.maxLoopDepth})`;
          overallWorst = overallTN;
          overallAvg = overallTN;
        }

        const orderValue = (s: string) => {
          if (!s) return 1;
          if (s.includes('^')) return 10 + Number(s.split('^')[1] || 0);
          if (s.includes('log')) return 5;
          if (s.includes('n')) return 3;
          if (s.includes('Exponential') || s.includes('^n')) return 100;
          return 1;
        };

        perFunction.forEach((f: any) => {
          const val = orderValue(f.complexity.bigO || f.complexity);
          const cur = orderValue(overallBigO);
          if (val > cur) {
            overallBigO = f.complexity.bigO;
            overallTN = f.complexity.tN_short || f.complexity.tN || f.complexity;
            overallBest = f.complexity.tN_best_short || f.complexity.tN_short || f.complexity.tN;
            overallAvg = f.complexity.tN_avg_short || f.complexity.tN_short || f.complexity.tN;
            overallWorst = f.complexity.tN_worst_short || f.complexity.tN_short || f.complexity.tN;
          }
        });

        const analysis = { global: tsResult.global, functions: perFunction, overall: { bigO: overallBigO, tN: overallTN, tN_best: overallBest, tN_avg: overallAvg, tN_worst: overallWorst } };

        const bigO = analysis?.overall?.bigO || 'O(1)';
        const tN = analysis?.overall?.tN || 'Θ(1)';
        const tN_best = analysis?.overall?.tN_best || tN;
        const tN_avg = analysis?.overall?.tN_avg || tN;
        const tN_worst = analysis?.overall?.tN_worst || tN;

        return NextResponse.json({ ok: true, analysis, bigO, tN, tN_best, tN_avg, tN_worst });
      } catch (e: any) {
        return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 });
      }
    }

    return NextResponse.json({ ok: false, error: 'Language not supported yet in serverless API' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || String(err) }, { status: 500 });
  }
}
