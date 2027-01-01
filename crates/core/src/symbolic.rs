//! Symbolic tests: forge follows every path through a test and asks an SMT solver for an input
//! that breaks it. The solver is a separate program, which Foundry does not bring along.

use crate::forge::{json_from, TestOpts, OUTPUTS};
use crate::process::first_line;
use crate::{Result, Studio, StudioError};
use serde::Deserialize;
use serde_json::{json, Value};

/// Solvers forge knows how to start by name, in the order to prefer them.
pub(crate) const SOLVERS: [&str; 5] = ["z3", "cvc5", "bitwuzla", "yices-smt2", "boolector"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbolic {
    #[serde(flatten)]
    opts: TestOpts,
    solver: String,
    /// Seconds for one question to the solver.
    timeout: Option<u32>,
    max_paths: Option<u32>,
    /// Iterations of a loop to follow.
    loop_bound: Option<u32>,
    /// Calls in one sequence, for invariants.
    invariant_symbolic_depth: Option<u32>,
}

impl Studio {
    pub(crate) fn symbolic_solvers(&self) -> Value {
        let found = SOLVERS.iter().filter_map(|name| {
            let path = self.find_helper(name)?;
            let version = first_line(&path, &["--version"])?;
            Some(json!({ "name": name, "path": path, "version": version }))
        });
        found.collect()
    }

    /// Forge runs `check_` functions only when it is told to do so symbolically.
    pub(crate) fn solver_args(&self, name: &str) -> Result<[String; 2]> {
        let known = SOLVERS.iter().find(|s| **s == name).and_then(|s| self.find_helper(s));
        let path = known.ok_or_else(|| StudioError::BadRequest(format!("The solver `{name}` is not installed")))?;
        Ok(["--symbolic".into(), format!("--symbolic-solver={}", path.display())])
    }

    pub(crate) fn forge_symbolic(&self, p: Symbolic) -> Result<Value> {
        let mut args: Vec<String> = ["test", "--json", "-vvvv", "--allow-failure"].map(String::from).into();
        args.extend(OUTPUTS.map(String::from));
        args.extend(self.solver_args(&p.solver)?);
        for (flag, v) in [
            ("timeout", p.timeout),
            ("max-paths", p.max_paths),
            ("loop", p.loop_bound),
            ("invariant-depth", p.invariant_symbolic_depth),
        ] {
            args.extend(v.map(|v| format!("--symbolic-{flag}={v}")));
        }
        args.extend(p.opts.args()?);
        let o = self.forge(args, &[p.opts.env(), self.beside(&p.opts)?].concat())?;
        json_from(&o.stdout).filter(Value::is_object).ok_or_else(|| o.failure("forge test --symbolic"))
    }
}
