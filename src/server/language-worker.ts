import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';
import { readProjectFile } from './sandbox-files.js';
import { misses, workspaceEntries } from './workspace-index.js';
import { sourceRange } from './text-range.js';

// Do not load tsconfig, tsserver plugins, packages, global libraries or run
// project code. Module resolution sees only the vetted in-memory source set.
function languageService(files:Map<string,string>,strictNullChecks=false) {
  return ts.createLanguageService({
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: name => files.has(name) ? ts.ScriptSnapshot.fromString(files.get(name)!) : undefined,
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '',
    getCompilationSettings: () => ({ allowJs: true, checkJs: true, noLib: true, types: [], strictNullChecks, jsx: ts.JsxEmit.Preserve,
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }),
    readFile: name => files.get(name),
    fileExists: name => files.has(name),
    readDirectory: () => [],
  });
}

// Parse before and after in memory. No project index traversal, file system
// module resolution, type checking, emission or execution for patch review.
function syntaxIssues(edits:{path:string;before:string;after:string}[]) {
  const texts=new Map<string,string>();
  for (const edit of edits) {
    texts.set('/before/'+edit.path,edit.before);
    texts.set('/after/'+edit.path,edit.after);
  }
  const service=languageService(texts);
  const issues=[];
  for (const {path} of edits) {
    const diagnostic=service.getSyntacticDiagnostics('/after/'+path)[0];
    if (!diagnostic || service.getSyntacticDiagnostics('/before/'+path).length) continue;
    const point=diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start??0);
    issues.push({path,code:'TS'+diagnostic.code,line:(point?.line??0)+1,column:(point?.character??0)+1,
      message:ts.flattenDiagnosticMessageText(diagnostic.messageText,' ').slice(0,240)});
  }
  return issues;
}

async function navigate() {
  const { root, file, source, line, column, action, first } = workerData;
  const extension = /\.[cm]?[jt]sx?$/i;
  const files = new Map<string, string>([['/' + file, source]]);
  let bytes = Buffer.byteLength(source);
  let partial = false;
  const skipped = misses();
  for await (const item of workspaceEntries(root, () => {}, skipped)) {
    if (item.path === file || !extension.test(item.path)) continue;
    if (files.size >= 4096 || bytes >= 16 * 1024 * 1024) { partial = true; break; }
    const entry = readProjectFile(root, item.path);
    if (!entry) { partial = true; continue; }
    bytes += Buffer.byteLength(entry.text);
    if (bytes > 16 * 1024 * 1024) { partial = true; break; }
    files.set('/' + item.path, entry.text);
  }
  const service=languageService(files);
  const name = '/' + file;
  const program = service.getProgram()!;
  const node = program.getSourceFile(name)!;
  const pos = node.getPositionOfLineAndCharacter(line - 1, column - 1);
  function locations(): readonly { fileName: string; textSpan: ts.TextSpan; detail?: string }[] {
    if (action === 'hover') {
      const info = service.getQuickInfoAtPosition(name, pos);
      return info ? [{ fileName: name, textSpan: info.textSpan,
        detail: ts.displayPartsToString(info.displayParts) + '\n' + ts.displayPartsToString(info.documentation) }] : [];
    }
    if (action === 'definition') return [...service.getDefinitionAtPosition(name, pos) ?? []];
    if (action === 'implementation') return service.getImplementationAtPosition(name, pos) ?? [];
    return service.getReferencesAtPosition(name, pos) ?? [];
  }
  const results = [];
  const entries = locations().filter(entry => files.has(entry.fileName));
  for (const entry of entries.slice(first, first + 64)) {
    const target = program.getSourceFile(entry.fileName)!;
    const point = target.getLineAndCharacterOfPosition(entry.textSpan.start);
    const start = target.getLineStarts()[point.line];
    const range = sourceRange(target.text, target.text, start + Math.max(0, point.character - 80),
      Math.min(target.getLineStarts()[point.line + 1] ?? target.text.length, start + point.character + 180));
    const text = (entry.detail ?? target.text.slice(range.start,range.end)).trim();
    results.push({path:entry.fileName.slice(1), line:point.line + 1, column:point.character + 1,
      text:text.slice(0,sourceRange(text,text,0,1000).end)});
  }
  parentPort!.postMessage({results, total:entries.length, partial:partial || skipped.unreadable>0, files:files.size});
}

// Only a hint for the built-in loop. Inspect exactly one supplied fragment
// in the existing isolated compiler. No project scan, emit or runtime calls.
function inspectSource(path:string,source:string) {
  const name='/'+path;
  const service=languageService(new Map([[name,source]]),true);
  if (service.getSyntacticDiagnostics(name).length) return;
  const program=service.getProgram();
  const file=program?.getSourceFile(name);
  if (!program || !file) return;
  const checker=program.getTypeChecker();
  const lines=source.split(/\r\n?|\n/);
  const findings=new Map<number,string>();
  const focused:{line:string;guard?:string}[]=[];
  const names=new Set<string>(workerData.names);
  const symbols=new Set<string>(workerData.symbols);
  const declarations:ts.FunctionDeclaration[]=[];
  const helpers=new Map<ts.Symbol,ts.VariableDeclaration>();
  const inputs=new Map<ts.Symbol,Set<string>>();
  const matches=new Set<ts.Symbol>();
  const note=(node:ts.Node,detail:string)=>{
    const start=file.getLineAndCharacterOfPosition(node.getStart(file)).line;
    if (file.getLineAndCharacterOfPosition(node.end).line===start) findings.set(start,detail);
  };
  // Resolve both sides of a pass-through guard to the same declaration.
  // A new allowed input is not necessarily a valid return value.
  function allowedValues(node:ts.Expression,symbol:ts.Symbol):boolean {
    if (ts.isParenthesizedExpression(node)) return allowedValues(node.expression,symbol);
    if (!ts.isBinaryExpression(node)) return false;
    if (node.operatorToken.kind===ts.SyntaxKind.BarBarToken)
      return allowedValues(node.left,symbol) && allowedValues(node.right,symbol);
    return node.operatorToken.kind===ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isIdentifier(node.left) &&
      checker.getSymbolAtLocation(node.left)===symbol && ts.isStringLiteral(node.right);
  }
  function visit(node:ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body && symbols.has(node.name.text)) declarations.push(node);
    if (workerData.mapping && ts.isIfStatement(node) && !node.elseStatement && ts.isBlock(node.parent) &&
        ts.isReturnStatement(node.thenStatement) && node.thenStatement.expression && ts.isIdentifier(node.thenStatement.expression)) {
      const symbol=checker.getSymbolAtLocation(node.thenStatement.expression);
      const guard=node.thenStatement.expression.getText(file);
      if (symbol && /^[a-zA-Z_$][\w$]{0,48}$/.test(guard) && allowedValues(node.expression,symbol))
        focused.push({line:node.getText(file),guard});
    }
    if (workerData.flags && (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
        ts.isIdentifier(node.expression) && node.expression.text==='RegExp' && !checker.getSymbolAtLocation(node.expression) &&
        node.arguments?.length===2 && ts.isStringLiteral(node.arguments[1])) {
      const flags=node.arguments[1];
      if (/^[dgimsuvy]*$/.test(flags.text) && new Set(flags.text).size===flags.text.length &&
          !(flags.text.includes('u') && flags.text.includes('v')) && flags.getText(file).length===flags.text.length+2)
        focused.push({line:flags.getText(file)});
    }
    // A default on a nullable scalar may collapse a valid result. Require
    // actual type information in the supplied fragment, never guess from
    // a property name or from another file. Skip chained conditions.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.BarBarToken &&
        (ts.isPropertyAccessExpression(node.left) || ts.isIdentifier(node.left)) &&
        !ts.isBinaryExpression(node.parent) && !ts.isBinaryExpression(node.right)) {
      const type=checker.getTypeAtLocation(node.left);
      if (type.isUnion() && type.types.some(t=>t.flags&ts.TypeFlags.Null) &&
          type.types.some(t=>t.flags&(ts.TypeFlags.String|ts.TypeFlags.Number|ts.TypeFlags.Boolean|ts.TypeFlags.BigInt) ||
            (t.isLiteral() && (t.value==='' || t.value===0)) || t===checker.getFalseType())) {
        note(node,'Logical OR also replaces defined values such as 0, false and empty strings. If only null or undefined should use the default, consider replacing || with ?? and keep both operands unchanged.');
      }
    }
    // A literal loop bound is worth checking for inclusive/exclusive
    // mistakes. A comparison elsewhere is not evidence of a loop bound.
    if (ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isForStatement(node)) {
      const condition=ts.isForStatement(node)?node.condition:node.expression;
      if (condition && ts.isBinaryExpression(condition) &&
          [ts.SyntaxKind.LessThanToken,ts.SyntaxKind.GreaterThanToken,ts.SyntaxKind.LessThanEqualsToken,ts.SyntaxKind.GreaterThanEqualsToken].some(k=>k===condition.operatorToken.kind) &&
          (ts.isNumericLiteral(condition.left) || ts.isNumericLiteral(condition.right)))
        note(condition,'Check whether the boundary itself should be included in this comparison. Prefer changing the operator to adding separate cases.');
    }
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer) &&
        ts.isCallExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression) &&
        node.expression.expression.name.text==='matchAll') {
      const pattern=node.expression.arguments[0];
      const binding=node.initializer.declarations[0]?.name;
      if (pattern && ts.isRegularExpressionLiteral(pattern) && binding && ts.isIdentifier(binding)) {
        // Only flag obvious variable repetition, excluding escaped operators,
        // character classes and the opening of a special group.
        const body=pattern.text.replace(/\\.|\[(?:\\.|[^\]\\])*\]|\(\?/g,'');
        const symbol=checker.getSymbolAtLocation(binding);
        if (symbol && /[?+*]|\{\d+,\d*\}/.test(body)) matches.add(symbol);
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.PlusToken &&
        ts.isNumericLiteral(node.right) && ts.isPropertyAccessExpression(node.left) && node.left.name.text==='index' &&
        ts.isIdentifier(node.left.expression)) {
      const id=node.left.expression;
      const symbol=checker.getSymbolAtLocation(id);
      if (symbol && matches.has(symbol) && /^[a-zA-Z_$][\w$]{0,48}$/.test(id.text))
        note(node,'The match end position for this variable-width pattern is '+id.text+'.index + '+id.text+'[0].length. Verify whether this line should use the match end.');
    }
    if (ts.isArrayLiteralExpression(node)) {
      // Two slots sourced from the same property, possibly with a default.
      for (let i=1;i<node.elements.length;i++) {
        const current=node.elements[i];
        const value=ts.isBinaryExpression(current) && current.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken ? current.left : current;
        if (!ts.isPropertyAccessExpression(value)) continue;
        const text=current.getText(file);
        if (/^[\w.$?]+$/.test(text) && text.length<=100 && text===node.elements[i-1].getText(file))
          note(current,'Adjacent positions repeat the same expression '+text+'. Check the mapping of computed values to the expected output.');
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
        ts.isArrowFunction(node.initializer) && node.initializer.parameters.length===1 && ts.isCallExpression(node.initializer.body)) {
      const symbol=checker.getSymbolAtLocation(node.name);
      if (symbol) helpers.set(symbol,node);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length===1) {
      const symbol=checker.getSymbolAtLocation(node.expression);
      if (symbol) {
        const args=inputs.get(symbol)??new Set();
        args.add(node.arguments[0].getText(file));
        inputs.set(symbol,args);
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(file);
  if (focused.length) {
    const {line}=focused[0];
    if (focused.length===1 && line.length<=240 && !/[\r\n]/.test(line) && source.indexOf(line)===source.lastIndexOf(line))
      return focused[0];
    return;
  }
  // Prefer a symbol the user explicitly named over unrelated patterns
  // in the rest of the file. Never follow references into another file.
  // A request may mention a second function solely to preserve it.
  // Keep a unique diagnostic in either function, never choose a whole
  // function arbitrarily just because it appeared first.
  const target=declarations.length===1 ? declarations[0] : undefined;
  if (declarations.length) {
    const ranges=declarations.map(node=>[file.getLineAndCharacterOfPosition(node.getStart(file)).line,
      file.getLineAndCharacterOfPosition(node.end).line]);
    for (const index of findings.keys()) if (!ranges.some(([a,b])=>a<=index && index<=b)) findings.delete(index);
  }
  const conversions=new Map<number,{line:string;replacement:string}>();
  const inherited=new Map<number,string>();
  const inspect=(node:ts.Node)=>{
    if (ts.isFunctionDeclaration(node) && target && node!==target) return;
    if (target && workerData.defaults && ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) &&
        ts.isObjectLiteralExpression(node.parent) && names.has(node.name.text) && ts.isNumericLiteral(node.initializer)) {
      // Infer a copying convention only from multiple sibling properties.
      const inputs=new Set<string>();
      let count=0;
      for(const sibling of node.parent.properties) {
        if (!ts.isPropertyAssignment(sibling) || !ts.isIdentifier(sibling.name)) continue;
        const value=sibling.initializer;
        if (ts.isBinaryExpression(value) && value.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken &&
            ts.isPropertyAccessExpression(value.left) && value.left.questionDotToken && ts.isIdentifier(value.left.expression) &&
            value.left.name.text===sibling.name.text) {
          inputs.add(value.left.expression.text);
          count++;
        }
      }
      const prefix=[...inputs][0]+'?.'+node.name.text+' ??';
      if (inputs.size===1 && count>=2 && /^[\w$]+\?\.[\w$]+ \?\?$/.test(prefix) && prefix.length<100) {
        note(node,'This property uses a constant where neighboring fields preserve the input.');
        inherited.set(file.getLineAndCharacterOfPosition(node.getStart(file)).line,prefix);
      }
    }
    if (ts.isConditionalExpression(node)) {
      const {whenTrue:a,whenFalse:b}=node;
      if (target && ts.isIdentifier(a) && ts.isBinaryExpression(b) && ts.isNumericLiteral(b.left) &&
          ts.isIdentifier(b.right) && a.text===b.right.text)
        note(node,'Check the constant in the alternative branch. Calculate the value in both branches before changing the surrounding algorithm.');
      if (workerData.integers && ts.isCallExpression(a) && ts.isCallExpression(b) &&
          ts.isIdentifier(a.expression) && ts.isIdentifier(b.expression) && a.expression.text===b.expression.text &&
          a.arguments.length===2 && b.arguments.length===2 && a.arguments.every((arg,i)=>
            ts.isCallExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text==='String' &&
            !checker.getSymbolAtLocation(arg.expression) && arg.arguments.length===1 && arg.arguments[0].getText(file)===b.arguments[i].getText(file))) {
        note(node,'String conversion makes comparisons lexicographic. BigInt can preserve integer precision. Check both operands in the numeric branch, keeping the other branch and comparator unchanged.');
        if (!checker.resolveName('BigInt',a,ts.SymbolFlags.Value,false)) {
          const line=a.getText(file);
          let replacement=line;
          for(const conversion of [...a.arguments].reverse()) {
            const offset=conversion.getStart(file)-a.getStart(file);
            replacement=replacement.slice(0,offset)+'BigInt'+replacement.slice(offset+'String'.length);
          }
          if (line.length<=160 && source.indexOf(line)===source.lastIndexOf(line))
            conversions.set(file.getLineAndCharacterOfPosition(a.getStart(file)).line,{line,replacement});
        }
      }
    }
    if (workerData.blanks && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text==='filter' && node.arguments.length===1 && ts.isArrowFunction(node.arguments[0])) {
      const predicate=node.arguments[0].body;
      if (ts.isBinaryExpression(predicate) && predicate.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken &&
          ts.isPropertyAccessExpression(predicate.left))
        note(predicate.left,'A non-empty string of whitespace is truthy. If blank values should be skipped, check trim() in the filter predicate only. Keep the original value for output.');
    }
    ts.forEachChild(node,inspect);
  };
  if (target || workerData.blanks || workerData.integers) inspect(target??file);
  if (target && !findings.size) {
    const line=target.getText(file);
    if (line.length<=420 && source.indexOf(line)===source.lastIndexOf(line)) return {line,block:true};
    return;
  }
  if (!findings.size && !declarations.length) for(const [symbol,helper] of helpers) {
    if ((inputs.get(symbol)?.size??0)>1)
      note(helper,'A shared transformation is called on different inputs. Check its definition before changing a single caller.');
  }
  if (findings.size!==1) return;
  const [index,detail]=[...findings][0];
  if (conversions.has(index)) return conversions.get(index);
  const line=lines[index];
  if (line?.trim() && line.length<=320 && lines.indexOf(line)===lines.lastIndexOf(line)) return {line,detail,prefix:inherited.get(index)};
}

if (workerData.action==='inspect') parentPort!.postMessage(inspectSource(workerData.file,workerData.source));
else if (workerData.action==='syntax') parentPort!.postMessage(syntaxIssues(workerData.edits));
else await navigate();
