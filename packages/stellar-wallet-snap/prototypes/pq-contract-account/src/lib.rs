#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    symbol_short, Bytes, BytesN, Env, Vec,
};

// Testnet-only: an immutable key and a no-op that requires account authorization.
#[contract]
pub struct PqAccount;

#[contractimpl]
impl PqAccount {
    pub fn __constructor(env: Env, public_key: BytesN<1312>) {
        env.storage()
            .instance()
            .set(&symbol_short!("key"), &public_key);
    }

    pub fn prove(env: Env) -> bool {
        env.current_contract_address().require_auth();
        true
    }
}

#[contractimpl]
impl CustomAccountInterface for PqAccount {
    type Signature = BytesN<2420>;
    type Error = soroban_sdk::Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        let public_key = env.storage().instance().get(&symbol_short!("key")).unwrap();
        env.crypto().ml_dsa_44_verify(
            &public_key,
            &signature_payload.into(),
            &signature,
            &Bytes::new(&env),
        );
        Ok(())
    }
}
