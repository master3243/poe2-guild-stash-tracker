from ctypes import POINTER, Structure, WinDLL, WinError, addressof, byref, c_void_p, create_string_buffer, get_last_error, string_at
from ctypes.wintypes import BOOL, DWORD, FILETIME, LPCWSTR, LPWSTR


CRED_TYPE_GENERIC = 1
CRED_PERSIST_LOCAL_MACHINE = 2
ERROR_NOT_FOUND = 1168


class Credential(Structure):
    _fields_ = [
        ("Flags", DWORD),
        ("Type", DWORD),
        ("TargetName", LPWSTR),
        ("Comment", LPWSTR),
        ("LastWritten", FILETIME),
        ("CredentialBlobSize", DWORD),
        ("CredentialBlob", c_void_p),
        ("Persist", DWORD),
        ("AttributeCount", DWORD),
        ("Attributes", c_void_p),
        ("TargetAlias", LPWSTR),
        ("UserName", LPWSTR),
    ]


api = WinDLL("Advapi32", use_last_error=True)
api.CredReadW.argtypes = (LPCWSTR, DWORD, DWORD, POINTER(POINTER(Credential)))
api.CredReadW.restype = BOOL
api.CredWriteW.argtypes = (POINTER(Credential), DWORD)
api.CredWriteW.restype = BOOL
api.CredFree.argtypes = (c_void_p,)
api.CredFree.restype = None


def read_credential(target):
    pointer = POINTER(Credential)()
    if not api.CredReadW(target, CRED_TYPE_GENERIC, 0, byref(pointer)):
        error = get_last_error()
        if error == ERROR_NOT_FOUND:
            return None
        raise WinError(error)
    try:
        entry = pointer.contents
        return string_at(entry.CredentialBlob, entry.CredentialBlobSize).decode("utf-8")
    finally:
        api.CredFree(pointer)


def save_credential(target, value):
    data = value.encode("utf-8")
    buffer = create_string_buffer(data)
    entry = Credential()
    entry.Type = CRED_TYPE_GENERIC
    entry.TargetName = target
    entry.CredentialBlobSize = len(data)
    entry.CredentialBlob = addressof(buffer)
    entry.Persist = CRED_PERSIST_LOCAL_MACHINE
    entry.UserName = "POESESSID"
    if not api.CredWriteW(byref(entry), 0):
        raise WinError(get_last_error())
