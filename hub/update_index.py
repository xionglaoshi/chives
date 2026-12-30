"""Install allshare.py next to this script when running outside the source tree."""
from datetime import datetime
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE if (HERE/'allshare.py').exists() else
                       HERE.parent/'packages/chives-data/src/chives_data'))
import allshare


def refresh(target):
    calendar = HERE/'trade_calendar.json'
    if not calendar.exists():
        calendar = HERE.parent/'config/trade_calendar.json'
    prices = allshare.refresh(target, calendar, datetime.now(allshare.ZONE), force=True, public=True)
    print(allshare.CODE, len(prices), max(prices))


if __name__ == '__main__':
    refresh(Path('/var/lib/chives-index/H00985.json'))
