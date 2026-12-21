# Violeta shop: how to put it online

1. Make a PayPal Business account and add your bank. At developer.paypal.com open
   Apps & Credentials, create an app and copy the SANDBOX client ID and secret.
2. Unzip, then upload the folder to a new GitHub repository.
3. On Render: create a PostgreSQL database and copy its Internal Database URL.
   Free databases expire, so pick a paid one before real customers.
4. On Render: create a Web Service from the repository (same region as the database).
   Build command: npm install     Start command: npm start
5. Add these settings (Environment):
   DATABASE_URL      the database URL
   SESSION_SECRET    a long random string
   ADMIN_PASSWORD    your own long password
   PAYPAL_CLIENT_ID  from your PayPal app
   PAYPAL_SECRET     from your PayPal app
   PAYPAL_MODE       sandbox
   BASE_URL          your site address, like https://yourname.onrender.com (no slash at end)
6. Open the site, tap Owner, log in and add a soap.
7. Test a payment using a sandbox buyer account from developer.paypal.com
   (Testing Tools, Sandbox Accounts).
8. When it works, use your LIVE client ID and secret and set PAYPAL_MODE to live.

Orders and shipping addresses show in your PayPal activity.
Never put your keys in GitHub.
