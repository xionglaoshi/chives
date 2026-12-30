"""Keep the comparison that issued a strategy signal available for diagnosis."""
import operator

import numpy as np


OPERATORS = {
    "gt": operator.gt,
    "gte": operator.ge,
    "lt": operator.lt,
    "lte": operator.le,
    "eq": operator.eq,
}


def measure(trace, stage, label, left, op, right, *, applicable=True):
    """Evaluate a scalar rule and optionally retain its operands."""
    if trace is not None:
        return bool(trace.compare(stage, label, np.nan if left is None else left,
                                  op, np.nan if right is None else right, applicable=applicable))
    return applicable and left is not None and right is not None and OPERATORS[op](left, right)


def fact(trace, stage, label, value):
    if trace is not None:
        trace.state(stage, label, bool(value), value is not None)
    return bool(value)


class Conditions:
    def __init__(self):
        self.criteria = []
        self._rows = []

    def compare(self, stage, label, left, op, right, *, applicable=True):
        left, right = np.broadcast_arrays(left, right)
        known = np.isfinite(left) & np.isfinite(right)
        result = applicable & known & OPERATORS[op](left, right)
        self.criteria.append({"stage": stage, "label": label, "operator": op})
        self._rows.append((known | (not applicable), result, left, right))
        return result

    def state(self, stage, label, result, known=True):
        result, known = np.broadcast_arrays(result, known)
        self.criteria.append({"stage": stage, "label": label})
        self._rows.append((known | result, result, None, None))
        return result

    def add(self, criterion, known, result, left, right):
        self.criteria.append(criterion)
        self._rows.append((known, result, left, right))

    def entries(self):
        return zip(self.criteria, self._rows)

    def row(self, index, number):
        def sample(values):
            return values[index] if values.ndim else values.item()

        return [
            (bool(sample(result)) if sample(known) else None,
             number(sample(left)) if left is not None else None,
             number(sample(right)) if right is not None else None)
            for known, result, left, right in self._rows
        ]

    def exit_evidence(self, index, number):
        return [dict(criterion, passed=passed, actual=actual, threshold=threshold)
                for criterion, (passed, actual, threshold) in zip(self.criteria, self.row(index, number))
                if criterion["stage"] == "退出"]

    def entry_evidence(self, index, number):
        return [dict(criterion, passed=passed, actual=actual, threshold=threshold)
                for criterion, (passed, actual, threshold) in zip(self.criteria, self.row(index, number))
                if criterion["stage"] != "退出"]
