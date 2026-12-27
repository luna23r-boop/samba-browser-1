"""도는 중 취소 — 결제 전이면 사지 않고 멈추고, 결제에 들어갔으면 취소했다고 답하지 않는다(2026-12-27)."""

import pytest
from langgraph.checkpoint.memory import MemorySaver

from samba_agent.agents.contracts import AgentResult, OrderRef
from samba_agent.agents.registry import Registry
from samba_agent.failures import FailReason
from samba_agent.queue.db import CANCEL_REQUESTED_KEY, PAY_STARTED_STEP, JobQueue
from samba_agent.queue.worker import Worker, WorkerDeps
from samba_agent.settings import DEFAULT_ROOT
from samba_agent.supervisor.graph import build_supervisor


@pytest.fixture()
def world(tmp_path):
    q = JobQueue(tmp_path / 'jobs.sqlite')
    log: list[str] = []
    sent: list[str] = []

    def make(during=None, buy_ok=True, phone=None) -> Worker:
        """during: {단계 이름: 그 단계가 도는 동안 부를 것}"""

        def step(name, **payload):
            def fn(_a):
                log.append(name)
                if during and name in during:
                    during[name]()
                if name == 'buy' and not buy_ok:
                    return AgentResult(status='needs_ai', reason='net::ERR_TIMED_OUT', fail_reason=FailReason.UNKNOWN)
                return AgentResult(status='ok', reason='정상', payload=payload)

            return fn

        worker: Worker
        graph = build_supervisor(
            Registry.load(DEFAULT_ROOT),
            {
                'buyer.musinsa': step('buy', account='a', card='현대', cost=89000, margin_pct=12.5),
                'payer': step('pay', paid=True),
                'recorder': step('record', saved=True),
                'verifier': step('verify'),
            },
            checkpointer=MemorySaver(),
            on_stage_start=lambda state, stage: worker.mark_stage(state, stage),
        )
        worker = Worker(
            WorkerDeps(
                queue=q,
                graph=graph,
                version='v',
                report=lambda _job, line: sent.append(line),
                parse_order=lambda job: OrderRef(
                    order_no=job.order_no, source='무신사', seller='포이즌', sku='S', qty=1
                ),
                phone_sources=phone or {},
                dry_run=False,
            )
        )
        return worker

    return q, log, sent, make


def test_결제_전에_취소하면_결제하지_않는다(world):
    q, log, sent, make = world
    q.enqueue('A1', 'U1', {}, None)
    got = []
    job = make({'buy': lambda: got.append(q.cancel('A1'))}).tick()
    assert got[0].state == 'running' and got[0].options[CANCEL_REQUESTED_KEY] is True
    assert log == ['buy']
    assert job.state == 'cancelled' and CANCEL_REQUESTED_KEY not in job.options
    assert any('결제하지 않고 멈췄다' in line for line in sent)


def test_결제에_들어갔으면_취소를_받지_않는다(world):
    q, log, _sent, make = world
    q.enqueue('A1', 'U1', {}, None)
    got = []
    job = make({'pay': lambda: got.append(q.cancel('A1'))}).tick()
    assert got[0].state == 'running' and CANCEL_REQUESTED_KEY not in got[0].options
    assert log == ['buy', 'pay', 'record', 'verify'] and job.state == 'done'


def test_취소한_주문은_일시_오류여도_다시_넣지_않는다(world):
    q, _log, _sent, make = world
    q.enqueue('A1', 'U1', {}, None)
    job = make({'buy': lambda: q.cancel('A1')}, buy_ok=False).tick()
    assert job.state == 'cancelled'
    assert q.claim() is None


def test_취소_뒤_다시_넣으면_정상으로_산다(world):
    q, log, _sent, make = world
    q.enqueue('A1', 'U1', {}, None)
    once = [lambda: q.cancel('A1')]
    make({'buy': lambda: once and once.pop()()}).tick()
    q.enqueue('A1', 'U1', {}, None)
    assert make().tick().state == 'done'
    assert log == ['buy', 'buy', 'pay', 'record', 'verify']


def test_폰_구매_중에는_취소를_받지_않는다(world):
    q, _log, _sent, make = world
    q.enqueue('A1', 'U1', {}, None)
    got = []

    def handler(_job, _order):
        got.append(q.cancel('A1'))
        return 'done', None, '샀다'

    assert make(phone={'무신사': handler}).tick().state == 'done'
    assert CANCEL_REQUESTED_KEY not in got[0].options


def test_여러_행을_취소하면_덜_된_행을_돌려준다(tmp_path):
    q = JobQueue(tmp_path / 'j.sqlite')
    q.enqueue('X', 'i', {}, None, wave_id='ord_A')
    q.enqueue('X', 'i', {}, None, wave_id='ord_B')
    paying = q.claim()
    q.progress(paying.id, agent='payer', step=PAY_STARTED_STEP)
    got = q.cancel('X')
    assert got.id == paying.id and got.state == 'running' and CANCEL_REQUESTED_KEY not in got.options


def test_취소를_받아_둔_채_꺼지면_다시_켜도_사지_않는다(tmp_path):
    path = tmp_path / 'j.sqlite'
    q = JobQueue(path)
    q.enqueue('A1', 'U1', {}, None)
    job = q.claim()
    q.cancel('A1')
    again = JobQueue(path)
    assert again.get_by_id(job.id).state == 'cancelled' and again.claim() is None
