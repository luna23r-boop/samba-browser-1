"""주문서를 다시 열 때도 수량을 본다 — 롯데온 재시도 두 곳이 수량 확인을 건너뛰던 고장(2026-12-27)."""

import inspect
import re
from types import SimpleNamespace

import pytest

from samba_agent.agents import buyer
from samba_agent.agents.buyer import AgentFailure


def _owner():
    return next(c for c in vars(buyer).values() if inspect.isclass(c) and '_checked_qty' in vars(c))


def test_수량이_다르면_멈춘다():
    a = SimpleNamespace(order=SimpleNamespace(qty=2))
    with pytest.raises(AgentFailure):
        _owner()._checked_qty(a, {'cost': 1000, 'qty': 1})
    snap = {'cost': 1000, 'qty': 2}
    assert _owner()._checked_qty(a, snap) is snap


def test_옵션을_다시_고르는_자리에서_수량_확인_없이_주문서를_열지_않는다():
    src = inspect.getsource(buyer)
    part = src[src.index("'진입 경로 주문서 가격 못 읽음") : src.index('로도 주문서를 못 열었다')]
    assert len(re.findall(r'_snapshot_once\(', part)) == 2
    assert len(re.findall(r'_checked_qty\(\s*a,\s*self\._snapshot_once\(', part)) == 2
