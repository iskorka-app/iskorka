-module(gleam@otp@internal@result2).
-compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
-export_type([result2/3]).

-type result2(DTX, DTY, DTZ) :: {ok, DTX, DTY} | {error, DTZ}.

