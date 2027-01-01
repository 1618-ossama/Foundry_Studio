//! What `forge test --json` answers, with the traces set apart.
//!
//! They are nearly all of it: of 500 tests that pass, 24 MB, of which nobody looks at more than a few. So they stay here,
//! as they came, and a view asks for those of one test.

use serde::de::{DeserializeSeed, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::value::RawValue;
use serde_json::{Map, Value};
use std::collections::HashMap;

/// Beyond this, only the traces of tests that failed are kept.
const MAX_TRACES: usize = 200 << 20;

/// By suite and test.
type ByTest = HashMap<(String, String), Box<RawValue>>;

#[derive(Default)]
pub struct Traces {
    /// Chosen by the page, so that it is not given those of another run.
    id: u64,
    of: ByTest,
}

#[derive(Deserialize)]
pub struct Wanted {
    id: u64,
    suite: String,
    test: String,
}

/// Where in the answer something is: suite > `test_results` > test > `traces`.
enum At {
    Suites,
    Suite(String),
    Tests(String),
    Test(String, String),
}
struct Part<'a> {
    at: At,
    traces: &'a mut ByTest,
}

impl<'de> DeserializeSeed<'de> for Part<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Part<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("the results of tests")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            let at = match &self.at {
                At::Suites => At::Suite(key.clone()),
                At::Suite(s) if key == "test_results" => At::Tests(s.clone()),
                At::Tests(s) => At::Test(s.clone(), key.clone()),
                At::Test(s, t) if key == "traces" => {
                    self.traces.insert((s.clone(), t.clone()), map.next_value()?);
                    continue;
                }
                _ => {
                    out.insert(key, map.next_value()?);
                    continue;
                }
            };
            let inner = map.next_value_seed(Part { at, traces: &mut *self.traces })?;
            out.insert(key, inner);
        }
        Ok(Value::Object(out))
    }
}

/// The results, and the traces that were among them. Nothing if it is not in the form that is known.
pub(crate) fn read(answer: &str) -> Option<(Value, ByTest)> {
    // Warnings may come before it.
    let starts = std::iter::once(0).chain(answer.match_indices('\n').map(|(i, _)| i + 1));
    starts.filter(|&i| answer[i..].starts_with('{')).find_map(|i| {
        let mut traces = ByTest::new();
        let part = Part { at: At::Suites, traces: &mut traces };
        let v = part.deserialize(&mut serde_json::Deserializer::from_str(&answer[i..])).ok()?;
        Some((v, traces))
    })
}

impl Traces {
    pub(crate) fn keep(&mut self, id: u64, results: &Value, mut of: ByTest) {
        let size = |of: &ByTest| of.values().map(|t| t.get().len()).sum::<usize>();
        if size(&of) > MAX_TRACES {
            of.retain(|(suite, test), _| results[suite]["test_results"][test]["status"] == "Failure");
        }
        *self = Self { id, of };
    }

    /// Nothing if they are not here any more.
    pub(crate) fn find(&self, w: &Wanted) -> Option<Value> {
        let all = self.of.get(&(w.suite.clone(), w.test.clone())).filter(|_| self.id == w.id)?;
        let mut all: Vec<(String, Value)> = serde_json::from_str(all.get()).ok()?;
        // Deploying the test contract itself is most of it (its whole bytecode, twice), and only of interest when its
        // constructor fails.
        all.retain(|(phase, t)| phase != "Deployment" || t["arena"][0]["trace"]["success"] == false);
        Some(serde_json::json!(all))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn answer() -> String {
        let phase = |p: &str, ok: bool| json!([p, { "arena": [{ "trace": { "success": ok } }] }]);
        let suites = json!({ "a.sol:A": { "duration": "1ms", "test_results": {
            "test_x()": { "status": "Success", "traces": [phase("Deployment", true), phase("Execution", false)] },
            "constructor": { "status": "Failure", "traces": [phase("Deployment", false)] },
            "test_y()": { "status": "Success", "kind": { "traces": 3 } } } } });
        format!("Warning: something\n{suites}\n")
    }

    #[test]
    fn traces_are_set_apart_from_the_results() {
        let (v, of) = read(&answer()).unwrap();
        assert_eq!(v["a.sol:A"]["test_results"]["test_x()"], json!({ "status": "Success" }));
        // Only those of a test.
        assert_eq!(v["a.sol:A"]["test_results"]["test_y()"]["kind"]["traces"], 3);
        assert_eq!((v["a.sol:A"]["duration"].as_str(), of.len()), (Some("1ms"), 2));

        let mut kept = Traces::default();
        kept.keep(7, &v, of);
        let phases = |id, test: &str| {
            let found = kept.find(&Wanted { id, suite: "a.sol:A".into(), test: test.into() })?;
            Some(found.as_array()?.iter().map(|t| t[0].as_str().unwrap().to_string()).collect::<Vec<_>>())
        };
        assert_eq!(phases(7, "test_x()"), Some(vec!["Execution".into()]));
        assert_eq!(phases(7, "constructor"), Some(vec!["Deployment".into()]));
        assert_eq!((phases(7, "test_y()"), phases(8, "test_x()")), (None, None), "none, and another run");
    }

    #[test]
    fn another_form_is_not_taken_for_results() {
        for other in ["", "[1]", "nothing", r#"{"a":{"test_results":{"t":null}}}"#, r#"{"a":3}"#] {
            assert!(read(other).is_none(), "{other}");
        }
        assert_eq!(read("{}").unwrap().0, json!({}));
    }
}
