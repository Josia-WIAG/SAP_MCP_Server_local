# Deployment Guide

This guide covers the two main deployment scenarios for the server: production deployment on **SAP BTP, Cloud Foundry** and configuration for **local development**.

## 1. Deployment to SAP BTP, Cloud Foundry (Production)

This is the recommended scenario for production use, taking full advantage of the BTP platform services.

### Prerequisites

Ensure that the following services are available and entitled in your BTP subaccount:

-   **Authorization & Trust Management (XSUAA)**: For role and permission management.
-   **Identity (IAS)**: For user authentication.
-   **Connectivity**: For secure connection to backend SAP systems.
-   **Destination**: For centralized management of system destinations.

### Step 1: Preparing BTP Services

Before deploying the application, you need to create instances of the BTP services it will use. These commands should be run only once.

```bash
# 1. Create the XSUAA service using your security configuration
# (Ensure the xs-security.json file is correct)
cf create-service xsuaa application sap-mcp-xsuaa -c xs-security.json

# 2. Create the connectivity service
cf create-service connectivity lite sap-mcp-connectivity

# 3. Create the destination service
cf create-service destination lite sap-mcp-destination
```

### Step 2: Build and Deploy the Application

With the services ready, you can proceed with the deployment.

```bash
# 1. Install project dependencies
npm install

# 2. Build the TypeScript source code and copy UI assets
npm run build

# 3. Build the MTA archive for BTP deployment
npm run build:btp

# 4. Deploy to Cloud Foundry
# The deploy command will use the configurations defined in mta.yaml
npm run deploy:btp
```

After the deployment, the application will start and automatically bind to the previously created services, as defined in the `mta.yaml` file.

### Step 3: Post-Deployment Configuration

1.  **Assign Roles**: In the BTP Cockpit, go to **Security > Role Collections** and assign the role collections (e.g., `MCPAdministrator`, `MCPUser`) to the users or user groups who need to access the application.

2.  **Configure Destinations**: In the BTP Cockpit, go to **Connectivity > Destinations** and create the necessary destinations to connect to your backend SAP systems (e.g., S/4HANA). Ensure that the authentication is set up correctly (e.g., `PrincipalPropagation`).

3.  **Verification**: Check the application's status with `cf apps` and access the `/health` endpoint to ensure everything is working correctly.

    ```bash
    # Check the app status
    cf apps

    # Verify the health check (replace with your URL)
    curl https://your-app-name.cfapps.region.hana.ondemand.com/health
    ```

## 2. Local installation

For this local variant, follow [README.local.md](../README.local.md). It uses direct HTTPS access to SAP, loopback-only MCP, and Node.js 22 from version 22.23.4. BTP services and IAS credentials are not required for the local quickstart.

```sh
git clone https://github.com/Josia-WIAG/SAP_MCP_Server_local.git
cd SAP_MCP_Server_local
npm ci
npm run setup:local
```

Edit the generated, Git-ignored `.env`: set `SAP_URL`, `SAP_CLIENT`, `SAP_USER` and `SAP_PASSWORD`. Then:

```sh
npm run check:local
npm run start:local
```

Connect a local MCP client using Streamable HTTP at `http://127.0.0.1:3000/mcp`. The configuration check does not contact SAP. A VPN/network connection and suitable SAP permissions are required for actual calls. Do not deploy this local authentication override to Cloud Foundry; the preceding BTP instructions belong to the separate BTP variant.

---

**Next Steps**: [Configuration Guide](./CONFIGURATION.md) | [Tool Reference](./TOOL_REFERENCE.md)