#!/usr/bin/python3
"""Unprivileged SSH entry. Identity is supplied by kernel SO_PEERCRED, not JSON."""
import base64
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import struct
import sys
import time

SOCKET = '/run/xian-oa-team-release.sock'
MAX_REQUEST = 16384
MAX_RESPONSE = 65536
TIMEOUT = 620

def installed_project_id():
    """Only a canonical, administrator-owned installed location selects a project."""
    entry = Path(__file__).absolute()
    directory = entry.parent
    if entry.name != 'entry.py' and not directory.name.startswith('dsh-release-'):
        return None  # Original OA entry, including its development source path.
    match = re.fullmatch(r'dsh-release-([a-z][a-z0-9-]{0,39})', directory.name)
    if entry.name != 'entry.py' or directory.parent != Path('/usr/local/libexec') or not match or str(entry) != __file__:
        raise ValueError('Invalid installed release path')
    for path in reversed((entry, *entry.parents)):
        metadata = path.lstat()
        if metadata.st_uid != 0 or metadata.st_mode & 0o022 or not (stat.S_ISREG(metadata.st_mode) if path == entry else stat.S_ISDIR(metadata.st_mode)):
            raise ValueError('Unsafe installed release path')
    return match.group(1)


def validate_request(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('Duplicate request field')
            result[key] = value
        return result
    request = json.loads(data, object_pairs_hook=unique)
    actions = {
        'check': ({'head'}, {'head'}),
        'promote': ({'releaseId'}, {'releaseId'}),
        'restore': ({'environment', 'jobId'}, {'environment', 'jobId'}),
        'start': ({'planId', 'confirmation', 'databaseRiskAccepted', 'mcpRestartAccepted', 'bundle'}, {'planId', 'confirmation', 'databaseRiskAccepted'}),
        'overview': (set(), set()), 'status': ({'jobId'}, set()),
        'accept': ({'jobId', 'confirmation'}, {'jobId', 'confirmation'}),
        'reconcile': ({'jobId'}, {'jobId'}),
        'migration_report': ({'jobId', 'offset', 'limit'}, {'jobId'}),
        'migration_retry': ({'jobId', 'confirmation', 'corrections'}, {'jobId', 'confirmation', 'corrections'}),
    }
    if type(request) is not dict or set(request) != {'action', 'body'} or type(request['action']) is not str or request['action'] not in actions or type(request['body']) is not dict:
        raise ValueError('Invalid action/body')
    allowed, required = actions[request['action']]
    body = request['body']
    if not set(body) <= allowed or not required <= set(body):
        raise ValueError('Invalid action fields')
    return request


def failure_job_response(request, result):
    """A failed deployment is readable data, not an entry/protocol failure."""
    allowed = {'jobId', 'environment', 'stage', 'createdAt', 'head', 'images', 'releaseId', 'actor',
               'status', 'accepted', 'updatedAt', 'elapsedSeconds', 'activity', 'mcp', 'observed',
               'database', 'errorCode', 'errorSummary', 'errorDetails', 'error', 'maintenance',
               'readOnly', 'matchesRecordedImages', 'matchesRecordedCompose', 'matchesRecordedMcp',
               'ok', 'deploymentProjectId', 'deploymentProtocolVersion', 'deploymentRepository',
               'deploymentBranch', 'deploymentMode'}
    if type(result) is dict and 'deploymentMode' in result and (result['deploymentMode'] != 'oa-only' or result.get('environment') != 'dev'):
        return False
    if request['action'] not in ('status', 'reconcile') or type(result) is not dict or not set(result) <= allowed:
        return False
    if 'ok' in result and result['ok'] is not True:
        return False
    if type(result.get('jobId')) is not str or not re.fullmatch('[a-f0-9]{32}', result['jobId']):
        return False
    if 'jobId' in request['body'] and result['jobId'] != request['body']['jobId']:
        return False
    if (result.get('environment') not in ('dev', 'test') or result.get('status') not in ('failed', 'uncertain')
            or result.get('accepted') is not False or result.get('errorCode') not in
            ('BUILD_FAILED', 'RELEASE_FAILED', 'DELIVERY_UNCERTAIN', 'DATABASE_RESTORED', 'DATABASE_RESTORE_FAILED')):
        return False
    summary = result.get('errorSummary')
    if type(summary) is not str or not summary.strip() or len(summary) > 4096 or result.get('error') != summary:
        return False
    actor, stage = result.get('actor'), result.get('stage')
    if (type(actor) is not str or not actor.strip() or len(actor) > 128 or re.search('[\x00-\x1f\x7f]', actor)
            or type(stage) is not str or not stage or len(stage) > 80):
        return False
    if any(type(result.get(key)) is not int or not 0 <= result[key] <= 9007199254740991
           for key in ('createdAt', 'updatedAt', 'elapsedSeconds')) or result['updatedAt'] < result['createdAt']:
        return False
    if 'head' in result and (type(result['head']) is not str or not re.fullmatch('[a-f0-9]{40}', result['head'])):
        return False
    if 'errorDetails' in result and (type(result['errorDetails']) is not list or len(result['errorDetails']) > 20
            or any(type(detail) is not str or len(detail) > 4096 for detail in result['errorDetails'])):
        return False
    if 'maintenance' in result and type(result['maintenance']) is not bool:
        return False
    if request['action'] == 'reconcile' and (result.get('readOnly') is not True
            or type(result.get('matchesRecordedImages')) is not bool or type(result.get('matchesRecordedCompose')) is not bool):
        return False
    return 'matchesRecordedMcp' not in result or type(result['matchesRecordedMcp']) is bool


def main():
    try:
        project_id = installed_project_id()
        endpoint = '/run/dsh-release-' + project_id + '.sock' if project_id else SOCKET
        if len(sys.argv) != 2 or len(sys.argv[1]) > 32768:
            raise ValueError()
        data = base64.b64decode(sys.argv[1], validate=True)
        if not data or len(data) > MAX_REQUEST:
            raise ValueError()
        request = validate_request(data)  # Broker independently revalidates. Never import writable code.
        metadata = os.lstat(endpoint)
        if not stat.S_ISSOCK(metadata.st_mode) or metadata.st_uid != 0 or stat.S_IMODE(metadata.st_mode) not in (0o660, 0o666):
            raise ValueError()
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(10)
            connection.connect(endpoint)
            _, uid, _ = struct.unpack('3i', connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
            if uid != 0:
                raise ValueError()
            connection.sendall(data)
            connection.shutdown(socket.SHUT_WR)
            output = bytearray()
            deadline = time.monotonic() + TIMEOUT
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([connection], [], [], remaining)[0]:
                    raise TimeoutError()
                chunk = connection.recv(8192)
                if not chunk:
                    break
                output.extend(chunk)
                if len(output) >= MAX_RESPONSE:
                    raise ValueError()
        result = json.loads(output)
        if type(result) is not dict:
            raise ValueError()
        print(json.dumps(result, separators=(',', ':')))
        return 1 if 'error' in result and not failure_job_response(request, result) else 0
    except Exception:
        print('{"error":"Team release entry failed; query status before retrying start"}')
        return 1

if __name__ == '__main__':
    sys.exit(main())
