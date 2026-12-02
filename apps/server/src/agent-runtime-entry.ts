// Agent 运行时子进程入口（服务器版）：先安装 parentPort 兼容层，再加载原版运行时
import './shim/utility-child'
import '../../electron/src/utility/agent-runtime'
