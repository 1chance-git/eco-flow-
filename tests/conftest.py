import pytest

from us_macro_monitor.storage.db import Store


def pytest_configure(config):
    config.addinivalue_line("markers", "live: hits real public APIs (skipped when unreachable)")


@pytest.fixture
def store():
    s = Store(":memory:")
    yield s
    s.close()
