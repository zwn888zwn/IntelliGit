// Parse ordinary argument quoting and pipes. Each argument is quoted again before
// it reaches the remote shell, so filenames and grep patterns stay literal.
const hasControl = (value: string) =>
    [...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

export function diagnosticCommand(input: string, cwd?: string): string {
    if (typeof input !== "string" || !input.trim() || input.length > 4096 || hasControl(input)) {
        throw new Error("请输入单行诊断命令（最多 4096 字符）。");
    }
    const stages: string[][] = [[]];
    let word = "",
        quote = "",
        started = false;
    const finish = () => {
        if (started) stages[stages.length - 1].push(word);
        word = "";
        started = false;
    };
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (c === "\\" && quote !== "'") {
            if (++i === input.length) throw new Error("命令末尾缺少转义字符。");
            // In double quotes, backslashes in regular expressions are literal.
            if (quote && !'\\"$`'.includes(input[i])) word += "\\";
            word += input[i];
            started = true;
        } else if (quote) {
            if (c === quote) quote = "";
            else word += c;
        } else if (c === "'" || c === '"') {
            started = true;
            quote = c;
        } else if (c === "|") {
            finish();
            stages.push([]);
        } else if (c === " ") {
            finish();
        } else {
            if (";&<>()$`".includes(c))
                throw new Error("使用普通参数和管道；文件名或正则中的特殊字符请加引号。");
            word += c;
            started = true;
        }
    }
    if (quote) throw new Error("命令引号未闭合。");
    finish();
    if (stages.length > 8) throw new Error("一次最多支持 8 段管道。");
    const literal = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
    const commands = stages.map(([name, ...args]) => {
        switch (name) {
            case "pwd":
            case "uptime":
            case "hostname":
                if (args.length) throw new Error(name + " 只支持不带参数运行。");
                break;
            case "ls":
            case "tail":
            case "head":
            case "grep":
            case "cat":
            case "wc":
            case "df":
                break;
            case "journalctl":
                for (let i = 0; i < args.length; i++) {
                    if (
                        [
                            "-u",
                            "--unit",
                            "-n",
                            "--lines",
                            "-p",
                            "--priority",
                            "--since",
                            "--until",
                        ].includes(args[i])
                    ) {
                        if (!args[++i] || args[i].startsWith("-"))
                            throw new Error("缺少 journalctl 选项参数。");
                    } else if (
                        !/^(--(?:unit|lines|priority|since|until)=.+|-n\d+|--no-pager|--utc|-b|-r)$/.test(
                            args[i],
                        )
                    ) {
                        throw new Error("journalctl 支持按服务、行数、时间和优先级读取日志。");
                    }
                }
                args.unshift("--no-pager");
                break;
            default:
                throw new Error(
                    "支持 ls、pwd、hostname、uptime、df、cat、head、tail、grep、wc 和 journalctl，以及它们之间的管道。",
                );
        }
        // GNU grep and friends can offer new options over time; expose their
        // common read-only flags, not arbitrary long-option extension points.
        const flags: Record<string, RegExp> = {
            ls: /^-[latrSh1dF]+$/,
            tail: /^-(?:n|c)?\d*$|^-q$/,
            head: /^-(?:n|c)?\d*$|^-q$/,
            grep: /^-[EinivFcHwxo]+$|^-[ABC]\d*$/,
            cat: /^-[nbsvET]+$/,
            wc: /^-[clmwL]+$/,
            df: /^-[hkPTi]+$/,
        };
        if (name in flags) {
            for (const arg of args) {
                if (arg === "--") break;
                if (arg !== "-" && arg.startsWith("-") && !flags[name].test(arg))
                    throw new Error(`${name} 不支持参数 ${arg}。`);
            }
        }
        return [name, ...args].map(literal).join(" ");
    });
    if (cwd !== undefined && (typeof cwd !== "string" || !cwd.startsWith("/") || hasControl(cwd)))
        throw new Error("工作目录必须是远端绝对路径。");
    return (cwd ? "cd " + literal(cwd) + " && " : "") + commands.join(" | ");
}
